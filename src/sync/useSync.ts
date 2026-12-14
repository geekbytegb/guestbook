import { useEffect, useRef, useState } from "react";
import { clearSync, syncStore } from "../db.ts";
import { syncAvailable } from "./config.ts";
import { SyncEngine } from "./engine.ts";
import type { EntriesChange, SyncStatus } from "./types.ts";

/**
 * 기기에 남아 있는 연결 상태(SyncRecord)가 어느 방문록의 것인지 적어 둔다.
 * 연결 키 자체가 아니라 거기서 계산한 방문록 ID 를 적는다. (비밀을 여러 곳에 남기지 않는다.)
 */
const MARKER_KEY = "geekbyte-guestbook:sync-book";
/** 끊긴 구독을 다시 잇고 남은 변경을 보내는 주기. */
const TICK_MS = 20_000;

/**
 * Firebase 코드는 연결했을 때만 내려받는다.
 * 서버 설정 없이 빌드하면 이 조건이 빌드 때 거짓으로 굳어, Firebase 코드가 배포물에 아예 들어가지 않는다.
 */
const loadClient = import.meta.env.VITE_FIREBASE_PROJECT_ID
  ? () => import("./client.ts")
  : null;

/** 연결을 시작하고 끝내는 일이 겹치지 않게 차례로 한다. */
let lifecycle: Promise<void> = Promise.resolve();

function chain(task: () => Promise<void>): void {
  lifecycle = lifecycle.then(task).catch((error: unknown) => {
    console.error("태블릿 연결을 준비하지 못했습니다.", error);
  });
}

/**
 * 연결 키가 있으면 다른 태블릿과 기록을 맞춘다.
 * engine 이 null 이 아니면, 기록을 저장·삭제할 때 반드시 engine 을 거쳐야 다른 태블릿에 전해진다.
 */
export function useSync(
  code: string | null,
  /** 기록을 다 읽어 화면이 준비된 뒤에 true 로 넘긴다. */
  enabled: boolean,
  onEntriesChanged: (change: EntriesChange) => void,
): { engine: SyncEngine | null; status: SyncStatus | null } {
  const [engine, setEngine] = useState<SyncEngine | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const handler = useRef(onEntriesChanged);
  useEffect(() => {
    handler.current = onEntriesChanged;
  }, [onEntriesChanged]);

  useEffect(() => {
    if (!enabled) return;
    if (!syncAvailable || !code) {
      // 연결을 끊었다. 남은 연결 상태를 비워, 다음에 연결할 때 예전 상태로 오해하지 않게 한다.
      chain(async () => {
        if (localStorage.getItem(MARKER_KEY) === null) return;
        await clearSync();
        localStorage.removeItem(MARKER_KEY);
      });
      return;
    }

    let cancelled = false;
    let current: SyncEngine | null = null;
    let timer: number | undefined;
    const wake = () => void current?.tick();

    chain(async () => {
      if (cancelled || !loadClient) return;
      const { connectTransport } = await loadClient();
      // 연결 키에서 암호화 열쇠와 서버에서의 자리(방문록 ID)를 계산한다.
      const { bookId, transport } = await connectTransport(code);
      if (cancelled) return;
      if (localStorage.getItem(MARKER_KEY) !== bookId) {
        // 다른 연결의 상태가 남아 있으면 "서버에 있던 기록이 없어졌다"고 잘못 판단해 기록을 지울 수 있다.
        await clearSync();
        localStorage.setItem(MARKER_KEY, bookId);
        if (cancelled) return;
      }
      current = new SyncEngine(syncStore, transport, {
        onEntriesChanged: (change) => handler.current(change),
        onStatus: (next) => {
          if (!cancelled) setStatus(next);
        },
      });
      current.start();
      setEngine(current);
      timer = window.setInterval(wake, TICK_MS);
      window.addEventListener("online", wake);
    });

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("online", wake);
      const stopping = current;
      setEngine(null);
      setStatus(null);
      // 하던 저장이 끝난 뒤에 다음 연결(또는 연결 상태 비우기)로 넘어간다.
      if (stopping) chain(() => stopping.stop());
    };
  }, [code, enabled]);

  return { engine, status };
}
