// 연결 엔진 테스트용 가짜 서버와 가짜 기기 저장소.
// 엔진이 통로에 기대하는 약속 가운데, 시트 통로에서는 일어나지 않는 경우(확인 전 미리 보기)까지 흉내 낸다:
// - 끊긴 동안 보낸 변경은 기기 메모리에 쌓였다가 다시 이어지면 순서대로 서버에 반영된다.
// - 쌓여 있는 변경은 그 기기의 목록에만 "확인 안 됨"으로 미리 보인다.
// - 앱이 꺼지면(crash) 쌓여 있던 변경은 사라진다.
// - 서버 규칙: 수정은 수정 시각이 커져야 하고 손글씨 유무는 바뀌지 않는다. 손글씨는 한 번만 올릴 수 있다.
// - 서버는 기록의 내용(암호문)을 볼 수 없다. 암호를 풀 수 없는 기록은 목록에서 따로 알려 준다.

import { SyncEngine } from "../../src/sync/engine.ts";
import { TransportError } from "../../src/sync/types.ts";

const clone = (value) => structuredClone(value);

export class FakeServer {
  entries = new Map();
  drawings = new Map();
  /** 방문록이 서버에 등록되어 열려 있는지. */
  open = true;
  /** 이 id 의 새 기록은 규칙 위반으로 거절한다. */
  rejectIds = new Set();
  /** 서버에는 있지만 암호를 풀 수 없는 기록의 id. (손상됐거나 누군가 고쳐 썼다.) */
  garbled = new Set();
  clients = new Set();

  connect() {
    const client = new FakeClient(this);
    this.clients.add(client);
    return client;
  }

  broadcast() {
    for (const client of [...this.clients]) client.deliver();
  }

  assertOpen() {
    if (!this.open) throw new TransportError("denied");
  }

  create(entry, drawing) {
    this.assertOpen();
    if (this.rejectIds.has(entry.id)) throw new TransportError("denied");
    if (this.entries.has(entry.id)) throw new TransportError("denied");
    this.entries.set(entry.id, clone(entry));
    if (drawing !== null) this.drawings.set(entry.id, drawing);
  }

  update(entry) {
    this.assertOpen();
    const current = this.entries.get(entry.id);
    if (!current) throw new TransportError("missing");
    if (!(entry.updatedAt > current.updatedAt)) {
      throw new TransportError("denied");
    }
    this.entries.set(entry.id, {
      ...clone(entry),
      hasDrawing: current.hasDrawing,
    });
    // 새로 올린 암호문은 다시 풀 수 있다.
    this.garbled.delete(entry.id);
  }

  remove(id) {
    this.assertOpen();
    this.entries.delete(id);
    this.drawings.delete(id);
  }
}

class FakeClient {
  online = true;
  /** 끊긴 동안 쌓인 변경. */
  queue = [];
  /** 마지막으로 받은 서버 내용. */
  cache = new Map();
  listener = null;

  constructor(server) {
    this.server = server;
  }

  subscribe(onData, onError) {
    const listener = { onData, onError };
    this.listener = listener;
    queueMicrotask(() => {
      if (this.listener === listener) this.deliver();
    });
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  deliver() {
    const listener = this.listener;
    if (!listener) return;
    if (this.online) {
      if (!this.server.open) {
        this.listener = null;
        listener.onError(true);
        return;
      }
      this.cache = new Map(
        [...this.server.entries].map(([id, entry]) => [id, clone(entry)]),
      );
    }
    const view = new Map(
      [...this.cache].map(([id, entry]) => [
        id,
        { ...entry, unconfirmed: false },
      ]),
    );
    for (const write of this.queue) write.preview(view);
    const unreadable = [...view.keys()].filter((id) =>
      this.server.garbled.has(id),
    );
    for (const id of unreadable) view.delete(id);
    listener.onData([...view.values()], this.online, unreadable);
  }

  write(apply, preview) {
    return new Promise((resolve, reject) => {
      if (!this.online) {
        this.queue.push({ apply, preview, resolve, reject });
        this.deliver();
        return;
      }
      try {
        apply();
        resolve();
      } catch (error) {
        reject(error);
      }
      this.server.broadcast();
    });
  }

  create(entry, drawing) {
    return this.write(
      () => this.server.create(entry, drawing),
      (view) => view.set(entry.id, { ...entry, unconfirmed: true }),
    );
  }

  update(entry) {
    return this.write(
      () => this.server.update(entry),
      (view) => {
        const current = view.get(entry.id);
        if (current) {
          view.set(entry.id, {
            ...clone(entry),
            hasDrawing: current.hasDrawing,
            unconfirmed: true,
          });
        }
      },
    );
  }

  remove(id) {
    return this.write(
      () => this.server.remove(id),
      (view) => view.delete(id),
    );
  }

  async getDrawing(id) {
    if (!this.online) throw new Error("offline");
    this.server.assertOpen();
    return this.server.drawings.get(id) ?? null;
  }

  goOffline() {
    this.online = false;
    this.deliver();
  }

  goOnline() {
    this.online = true;
    const queued = this.queue;
    this.queue = [];
    for (const write of queued) {
      try {
        write.apply();
        write.resolve();
      } catch (error) {
        write.reject(error);
      }
    }
    this.server.broadcast();
  }

  /** 앱이 꺼졌다. 아직 서버에 가지 못한 변경은 사라진다. */
  crash() {
    this.listener = null;
    this.queue = [];
    this.server.clients.delete(this);
  }
}

/** 기기 안 저장소(IndexedDB)를 대신하는 메모리 저장소. 앱을 껐다 켜도 남는 부분이다. */
export class MemoryStore {
  entries = new Map();
  sync = new Map();

  async listEntries() {
    return [...this.entries.values()].map(clone);
  }

  async getEntry(id) {
    const entry = this.entries.get(id);
    return entry ? clone(entry) : null;
  }

  async listSync() {
    return [...this.sync.values()].map(clone);
  }

  async apply({
    putEntries = [],
    deleteEntryIds = [],
    putSync = [],
    deleteSyncIds = [],
  }) {
    for (const entry of putEntries) this.entries.set(entry.id, clone(entry));
    for (const id of deleteEntryIds) this.entries.delete(id);
    for (const record of putSync) this.sync.set(record.id, clone(record));
    for (const id of deleteSyncIds) this.sync.delete(id);
  }
}

/** 태블릿 한 대: 저장소 + 서버 연결 + 엔진. store 를 넘기면 "앱을 다시 켠" 태블릿이 된다. */
export function tablet(server, store = new MemoryStore()) {
  const client = server.connect();
  const device = {
    store,
    client,
    status: null,
    changes: [],
    engine: null,
    entry: (id) => store.entries.get(id) ?? null,
    ids: () => [...store.entries.keys()].sort(),
    record: (id) => store.sync.get(id) ?? null,
  };
  device.engine = new SyncEngine(store, client, {
    onEntriesChanged: (change) => device.changes.push(change),
    onStatus: (status) => {
      device.status = status;
    },
  });
  device.engine.start();
  return device;
}

/** 엔진들이 하던 일을 모두 끝낼 때까지 기다린다. */
export async function settle(...devices) {
  for (let round = 0; round < 8; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.all(devices.map((device) => device.engine.idle()));
  }
}
