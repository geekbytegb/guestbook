import { initializeApp } from "firebase/app";
import {
  connectFirestoreEmulator,
  initializeFirestore,
  memoryLocalCache,
  type Firestore,
} from "firebase/firestore";
import { emulatorHost, firebaseConfig } from "./config.ts";
import { openBook } from "./crypto.ts";
import { createFirestoreTransport } from "./firestore.ts";
import type { Transport } from "./types.ts";

// 이 파일은 태블릿을 연결했을 때만 불러온다. (연결하지 않으면 Firebase 코드를 내려받지 않는다.)

let firestore: Firestore | null = null;

function getDb(): Firestore {
  if (firestore) return firestore;
  // 보내지 못한 변경은 엔진이 기기 저장소에 따로 적어 두므로, Firebase 쪽은 메모리만 쓴다.
  const db = initializeFirestore(initializeApp(firebaseConfig), {
    localCache: memoryLocalCache(),
  });
  if (emulatorHost) {
    const [host, port] = emulatorHost.split(":");
    connectFirestoreEmulator(db, host, Number(port) || 8080);
  }
  firestore = db;
  return db;
}

/** 이 연결 키의 방문록으로 가는 통로를 만든다. 오가는 기록은 연결 키로 암호화된다. */
export async function connectTransport(
  code: string,
): Promise<{ bookId: string; transport: Transport }> {
  const cipher = await openBook(code);
  return {
    bookId: cipher.bookId,
    transport: createFirestoreTransport(getDb(), cipher),
  };
}
