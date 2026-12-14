import { parseRemote } from "./remote.ts";
import {
  TransportError,
  type ListedEntry,
  type RemoteEntry,
  type Transport,
} from "./types.ts";

// 구글 시트(에 붙은 Apps Script 웹 앱)를 통로로 쓰는 구현. 상대편은 apps-script/Code.js 다.
//
// 시트는 바뀐 것을 먼저 알려 주지 못하므로, 몇 초마다 "내가 가진 것과 달라졌는지" 물어본다.
// 요청은 한 가지뿐이다: 보낼 변경과 받고 싶은 손글씨를 한꺼번에 싣고, 표의 최신 내용을 받아 온다.
//
//   보내는 것  { v, token, have, ops: [create | update | remove], want: [손글씨를 받을 기록 ID] }
//   받는 것    { ok: true, rev, results, entries?, unreadable?, drawings? }  또는  { ok: false, error }
//
// 요청은 한 번에 하나만 보낸다. 변경을 보낸 요청과 목록을 받는 요청이 엇갈리면,
// 방금 올린 기록이 빠진 예전 목록을 보고 "다른 태블릿이 지웠다"고 오해할 수 있기 때문이다.

/** 주고받는 형식의 번호. apps-script/Code.js 의 PROTOCOL 과 같아야 한다. */
export const PROTOCOL = 1;

/** 다른 태블릿의 변경을 확인하는 주기. */
const POLL_MS = 5_000;
/** 요청 하나에 싣는 변경 수와 글자 수. (스크립트가 받는 한도보다 넉넉히 작게 잡는다.) */
const MAX_OPS = 20;
const MAX_CHARS = 3_000_000;
/** 요청 하나로 받는 손글씨 수. */
const MAX_WANT = 4;

const ID = /^[\w-]{1,64}$/;

/** 요청 본문을 보내고 스크립트의 대답(JSON)을 돌려준다. 닿지 못하면 던진다. */
export type Post = (body: string) => Promise<unknown>;

type Op =
  | { op: "create"; entry: RemoteEntry; drawing: string | null }
  | { op: "update"; entry: RemoteEntry }
  | { op: "remove"; id: string };

interface Job {
  op: Op;
  chars: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

interface Waiter {
  resolve: (drawing: string | null) => void;
  reject: (error: unknown) => void;
}

interface Listener {
  onData: Parameters<Transport["subscribe"]>[0];
  onError: Parameters<Transport["subscribe"]>[1];
}

/** 마지막으로 받은 표의 내용. */
interface Snapshot {
  entries: ListedEntry[];
  unreadable: string[];
}

type Outcome = "ok" | "offline" | "denied";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 스크립트가 보낸 목록을 검사해 읽는다. 형식이 맞지 않는 기록은 "읽을 수 없음"으로 돌린다. */
function readSnapshot(entries: unknown[], unreadable: unknown): Snapshot {
  const snapshot: Snapshot = { entries: [], unreadable: [] };
  const seen = new Set<string>();
  const skip = (id: unknown) => {
    if (typeof id !== "string" || !ID.test(id) || seen.has(id)) return;
    seen.add(id);
    snapshot.unreadable.push(id);
  };
  for (const raw of entries) {
    const id = isRecord(raw) ? raw.id : null;
    const entry =
      typeof id === "string" && !seen.has(id) ? parseRemote(id, raw) : null;
    if (entry) {
      seen.add(entry.id);
      snapshot.entries.push({ ...entry, unconfirmed: false });
    } else {
      skip(id);
    }
  }
  if (Array.isArray(unreadable)) unreadable.forEach(skip);
  return snapshot;
}

export function createSheetTransport(
  post: Post,
  token: string,
  pollMs: number = POLL_MS,
): Transport {
  const jobs: Job[] = [];
  const waiters = new Map<string, Waiter[]>();
  let listener: Listener | null = null;
  /** 가지고 있는 내용의 판 번호. 표가 그대로면 스크립트가 목록을 다시 보내지 않는다. */
  let rev: string | null = null;
  let snapshot: Snapshot | null = null;
  let busy = false;
  /** 요청을 보내는 사이에 보낼 것이 더 생겼다. 끝나는 대로 이어서 보낸다. */
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function takeJobs(): Job[] {
    let count = 0;
    let chars = 0;
    while (count < jobs.length && count < MAX_OPS) {
      chars += jobs[count].chars;
      // 손글씨가 커도 변경 하나는 반드시 보낸다.
      if (count > 0 && chars > MAX_CHARS) break;
      count += 1;
    }
    return jobs.splice(0, count);
  }

  function takeWaiters(ids: string[]): Waiter[][] {
    return ids.map((id) => {
      const list = waiters.get(id) ?? [];
      waiters.delete(id);
      return list;
    });
  }

  /** 대답을 읽어 기다리던 쪽에 결과를 알린다. wantedIds 와 wanted 는 같은 순서다. */
  function settle(
    answer: unknown,
    sent: Job[],
    wantedIds: string[],
    wanted: Waiter[][],
  ): Outcome {
    const retry = new Error("시트에 닿지 못했습니다.");
    const giveUp = (outcome: Outcome): Outcome => {
      // 요청 전체가 받아들여지지 않았다. 기록마다의 거절이 아니므로 다음에 그대로 다시 보낸다.
      for (const job of sent) job.reject(retry);
      for (const list of wanted) for (const item of list) item.reject(retry);
      return outcome;
    };
    if (!isRecord(answer)) return giveUp("offline");
    if (answer.ok !== true) {
      return giveUp(answer.error === "denied" ? "denied" : "offline");
    }
    if (typeof answer.rev !== "string") return giveUp("offline");

    const results = Array.isArray(answer.results) ? answer.results : [];
    sent.forEach((job, index) => {
      const result: unknown = results[index];
      if (result === "ok") job.resolve();
      else if (result === "missing") job.reject(new TransportError("missing"));
      else if (result === "denied") job.reject(new TransportError("denied"));
      else job.reject(retry);
    });

    const drawings = isRecord(answer.drawings) ? answer.drawings : {};
    wanted.forEach((list, index) => {
      const drawing: unknown = drawings[wantedIds[index]];
      for (const item of list) {
        item.resolve(typeof drawing === "string" ? drawing : null);
      }
    });

    if (Array.isArray(answer.entries)) {
      snapshot = readSnapshot(answer.entries, answer.unreadable);
      rev = answer.rev;
    } else if (snapshot === null || answer.rev !== rev) {
      // 목록 없이 "그대로"라고 했는데 가진 내용이 없다. 다음에 전체를 다시 받는다.
      rev = null;
      return "offline";
    }
    return "ok";
  }

  async function cycle(): Promise<void> {
    if (busy) {
      again = true;
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    if (!listener && jobs.length === 0 && waiters.size === 0) return;

    busy = true;
    again = false;
    const current = listener;
    const sent = takeJobs();
    const wantedIds = [...waiters.keys()].slice(0, MAX_WANT);
    const wanted = takeWaiters(wantedIds);
    let answer: unknown = null;
    try {
      answer = await post(
        JSON.stringify({
          v: PROTOCOL,
          token,
          have: rev,
          ops: sent.map((job) => job.op),
          want: wantedIds,
        }),
      );
    } catch {
      // 닿지 못했다. 아래에서 "끊김"으로 다룬다.
    }
    const outcome = settle(answer, sent, wantedIds, wanted);
    busy = false;

    if (current !== null && current === listener) {
      if (outcome === "denied") {
        // 연결 키가 맞지 않거나 시트에서 연결을 끊었다. 다시 구독할 때까지 묻지 않는다.
        listener = null;
        rev = null;
        snapshot = null;
        current.onError(true);
      } else {
        current.onData(
          snapshot?.entries ?? [],
          outcome === "ok",
          snapshot?.unreadable ?? [],
        );
      }
    }

    if (again || jobs.length > 0 || waiters.size > 0) {
      // 방금 실패했으면 바로 다시 두드리지 않고 한 주기를 쉰다.
      timer = setTimeout(() => void cycle(), outcome === "ok" ? 0 : pollMs);
    } else if (listener) {
      timer = setTimeout(() => void cycle(), pollMs);
    }
  }

  function enqueue(op: Op, chars: number): Promise<void> {
    return new Promise((resolve, reject) => {
      jobs.push({ op, chars, resolve, reject });
      void cycle();
    });
  }

  return {
    subscribe(onData, onError) {
      const mine: Listener = { onData, onError };
      listener = mine;
      // 새로 구독하면 표 전체를 다시 받는다.
      rev = null;
      void cycle();
      return () => {
        if (listener !== mine) return;
        listener = null;
        clearTimeout(timer);
        timer = undefined;
      };
    },

    create(entry, drawing) {
      return enqueue({ op: "create", entry, drawing }, drawing?.length ?? 0);
    },

    update(entry) {
      return enqueue({ op: "update", entry }, 0);
    },

    remove(id) {
      return enqueue({ op: "remove", id }, 0);
    },

    getDrawing(id) {
      return new Promise((resolve, reject) => {
        const list = waiters.get(id) ?? [];
        list.push({ resolve, reject });
        waiters.set(id, list);
        void cycle();
      });
    },

    refresh() {
      if (!busy) void cycle();
    },
  };
}
