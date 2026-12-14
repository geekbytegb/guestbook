import { isValidDrawing } from "../entries.ts";
import type { Entry } from "../types.ts";
import { canUploadDrawing, fromRemote, toRemote } from "./remote.ts";
import {
  TransportError,
  type Changes,
  type EntriesChange,
  type ListedEntry,
  type SyncRecord,
  type SyncState,
  type SyncStatus,
  type SyncStore,
  type Transport,
} from "./types.ts";

// 한 태블릿의 기록을 서버와 맞추는 엔진.
//
// 원칙
// - 기록의 원본은 기기 안 저장소다. 서버와 끊겨도 입장·퇴장은 그대로 되고,
//   보내지 못한 변경은 기기에 적어 두었다가(SyncRecord.pending) 이어지면 보낸다.
// - 같은 기록이 두 곳에서 바뀌면 updatedAt 이 큰 쪽이 이긴다.
//   (withCheckout 이 바꿀 때마다 updatedAt 을 키우므로 기기 시계가 달라도 순서가 뒤집히지 않는다.)
// - 삭제가 이긴다. 다른 태블릿에서 지운 기록은 이 태블릿에서도 지운다.
// - 서버가 확인해 준 것만 "서버에 있다"고 적는다. 그래야 서버 목록에 없는 기록을
//   "다른 태블릿이 지웠다"고 판단해도 아직 올라가지 못한 기록을 잃지 않는다.
// - 서버의 최신 목록을 한 번 받기 전에는 아무것도 보내지 않는다.
//   (무엇이 이미 서버에 있는지 알아야 새로 올릴지, 고칠지 정할 수 있다.)

interface Head {
  updatedAt: number;
  hasDrawing: boolean;
}

export interface SyncHooks {
  /** 서버에서 온 변경으로 기기 안 기록이 바뀌었다. */
  onEntriesChanged(change: EntriesChange): void;
  onStatus(status: SyncStatus): void;
  now?: () => number;
}

function blank(id: string): SyncRecord {
  return {
    id,
    pending: null,
    onServer: false,
    needsDrawing: false,
    rejected: false,
  };
}

function head(entry: Entry): Head {
  return { updatedAt: entry.updatedAt, hasDrawing: entry.drawing !== null };
}

function failureOf(error: unknown) {
  return error instanceof TransportError ? error.failure : null;
}

function sameStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.state === b.state &&
    a.pending === b.pending &&
    a.rejected === b.rejected &&
    a.unreadable === b.unreadable &&
    a.lastSyncedAt === b.lastSyncedAt
  );
}

export class SyncEngine {
  private readonly store: SyncStore;
  private readonly transport: Transport;
  private readonly hooks: SyncHooks;

  /** 기기 안 기록의 요약. 매번 저장소 전체(손글씨 포함)를 읽지 않으려고 메모리에 둔다. */
  private readonly heads = new Map<string, Head>();
  private readonly records = new Map<string, SyncRecord>();
  /** 지금 서버로 보내는 중인 기록. 같은 것을 두 번 보내지 않는다. */
  private readonly inflight = new Set<string>();

  private queue: Promise<unknown> = Promise.resolve();
  private unsubscribe: (() => void) | null = null;
  private stopped = false;
  /** 서버의 최신 목록을 이번 실행에서 한 번 이상 받았다. */
  private ready = false;
  private state: SyncState = "connecting";
  /** 서버에 있지만 이 연결 키로 풀 수 없는 기록 수. */
  private unreadable = 0;
  private lastSyncedAt: number | null = null;
  private published: SyncStatus | null = null;

  constructor(store: SyncStore, transport: Transport, hooks: SyncHooks) {
    this.store = store;
    this.transport = transport;
    this.hooks = hooks;
  }

  start(): void {
    void this.run(async () => {
      for (const entry of await this.store.listEntries()) {
        this.heads.set(entry.id, head(entry));
      }
      for (const record of await this.store.listSync()) {
        this.records.set(record.id, record);
      }
      this.publish();
    });
    this.subscribe();
  }

  /**
   * 연결을 끝낸다. 하던 저장이 끝나면 resolve 한다.
   * 멈춘 뒤에는 서버 상태(SyncRecord)를 더 적지 않으므로, 이어서 저장소를 비워도 안전하다.
   */
  stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    return this.idle();
  }

  /** 주기적으로 부른다: 끊긴 구독을 다시 잇고, 남은 변경을 보내고, 다른 태블릿의 변경을 확인한다. */
  tick(): Promise<void> {
    this.subscribe();
    this.transport.refresh?.();
    return this.flush();
  }

  /** 이 기기에서 만든·바꾼 기록을 저장하고 서버로 보낼 목록에 올린다. */
  async save(entries: Entry[]): Promise<void> {
    if (entries.length === 0) return;
    await this.run(() =>
      this.commit(
        {
          putEntries: entries,
          putSync: entries.map((entry) => {
            const record = this.records.get(entry.id) ?? blank(entry.id);
            return {
              ...record,
              pending: "put" as const,
              rejected: false,
              // 이 기기에서 지운 기록을 다시 들였다(백업 불러오기). 서버에서는 지워지는 중일 수 있으므로
              // "서버에 있다"는 표시를 거둔다. 그러지 않으면 서버 목록에서 빠진 것을 보고 다시 지워 버린다.
              // (아직 서버에 남아 있다면 다음 목록에서 다시 표시된다.)
              onServer: record.pending === "delete" ? false : record.onServer,
            };
          }),
        },
        false,
      ),
    );
    void this.flush();
  }

  /** 이 기기에서 기록을 지우고, 서버(다른 태블릿)에서도 지우도록 목록에 올린다. */
  async remove(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.run(() =>
      this.commit(
        {
          deleteEntryIds: ids,
          putSync: ids.map((id) => ({
            ...blank(id),
            onServer: this.records.get(id)?.onServer ?? false,
            pending: "delete" as const,
          })),
        },
        false,
      ),
    );
    void this.flush();
  }

  /** 하던 일이 모두 저장소에 반영될 때까지 기다린다. (테스트용) */
  idle(): Promise<void> {
    return this.run(async () => {});
  }

  // ------------------------------------------------------------ 내부

  /** 저장소를 건드리는 일은 한 번에 하나씩 차례로 한다. */
  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => {});
    return result;
  }

  private subscribe(): void {
    if (this.stopped || this.unsubscribe) return;
    // 거절됐던 기록은 연결을 다시 맺을 때 한 번 더 보내 본다.
    void this.run(() =>
      this.commit(
        {
          putSync: [...this.records.values()]
            .filter((record) => record.rejected)
            .map((record) => ({ ...record, rejected: false })),
        },
        false,
      ),
    );
    this.unsubscribe = this.transport.subscribe(
      (entries, fromServer, unreadable = []) => {
        void this.run(() => this.onRemote(entries, fromServer, unreadable));
      },
      (denied) => {
        this.unsubscribe = null;
        this.ready = false;
        this.state = denied ? "denied" : "offline";
        this.publish();
      },
    );
  }

  /** 서버의 전체 목록과 기기 안 기록을 견주어 맞춘다. */
  private async onRemote(
    remote: ListedEntry[],
    fromServer: boolean,
    unreadable: string[],
  ): Promise<void> {
    if (this.stopped) return;
    const putEntries: Entry[] = [];
    const deleteEntryIds: string[] = [];
    const putSync: SyncRecord[] = [];
    const deleteSyncIds: string[] = [];
    // 풀 수 없는 기록도 서버에 "있는" 것이다. 지워진 것으로 보고 기기 안 기록을 지우면 안 된다.
    // (내용을 알 수 없으니 기기 안 기록은 그대로 둔다.)
    const seen = new Set<string>(unreadable);
    this.unreadable = unreadable.length;

    for (const item of remote) {
      seen.add(item.id);
      // 이 기기가 보낸 변경이 아직 확인되지 않았다. 확인된 목록이 올 때까지 판단을 미룬다.
      if (item.unconfirmed) continue;
      const record = this.records.get(item.id);
      // 이 기기에서 지운 기록이다. 서버에서 지워질 때까지 다시 들이지 않는다.
      if (record?.pending === "delete") continue;
      const local = this.heads.get(item.id);

      if (!local) {
        putEntries.push(fromRemote(item));
        putSync.push({
          ...blank(item.id),
          onServer: true,
          needsDrawing: item.hasDrawing,
        });
      } else if (item.updatedAt > local.updatedAt) {
        // 다른 태블릿의 변경이 더 새롭다. (예: 출구 태블릿에서 퇴장)
        const current = await this.store.getEntry(item.id);
        const drawing = current?.drawing ?? null;
        putEntries.push({ ...fromRemote(item), drawing });
        putSync.push({
          ...blank(item.id),
          onServer: true,
          needsDrawing: item.hasDrawing && drawing === null,
        });
      } else if (item.updatedAt === local.updatedAt) {
        if (!record || !record.onServer || record.pending || record.rejected) {
          putSync.push({
            ...(record ?? blank(item.id)),
            pending: null,
            onServer: true,
            rejected: false,
            needsDrawing:
              record?.needsDrawing ?? (item.hasDrawing && !local.hasDrawing),
          });
        }
      } else if (
        !record?.rejected &&
        (record?.pending !== "put" || !record.onServer)
      ) {
        // 이 기기의 변경이 더 새롭다. 서버로 보낸다.
        putSync.push({
          ...(record ?? blank(item.id)),
          pending: "put",
          onServer: true,
        });
      }
    }

    if (fromServer) {
      for (const id of this.heads.keys()) {
        if (seen.has(id)) continue;
        const record = this.records.get(id);
        if (record?.onServer) {
          // 서버에 있던 기록이 없어졌다 = 다른 태블릿에서 지웠다.
          deleteEntryIds.push(id);
          deleteSyncIds.push(id);
        } else if (record?.pending !== "put" && !record?.rejected) {
          // 아직 서버에 올라간 적 없는 기록이다.
          putSync.push({ ...(record ?? blank(id)), pending: "put" });
        }
      }
      this.ready = true;
      this.lastSyncedAt = this.now();
    }
    this.state = fromServer ? "online" : "offline";

    await this.commit(
      { putEntries, deleteEntryIds, putSync, deleteSyncIds },
      true,
    );
    this.publish();
    if (fromServer) void this.flush();
  }

  /** 서버로 보낼 것을 보낸다. 서버의 최신 목록을 받은 뒤에만 한다. */
  private flush(): Promise<void> {
    return this.run(async () => {
      if (this.stopped || !this.ready) return;
      for (const record of [...this.records.values()]) {
        if (this.inflight.has(record.id)) continue;
        if (record.pending === "put") void this.sendPut(record);
        else if (record.pending === "delete") void this.sendDelete(record.id);
        else if (record.needsDrawing) void this.fetchDrawing(record.id);
      }
    });
  }

  private async sendPut(record: SyncRecord): Promise<void> {
    const { id } = record;
    this.inflight.add(id);
    const result = { changedMeanwhile: false };
    try {
      const entry = await this.store.getEntry(id);
      if (!entry) {
        await this.run(() => this.commit({ deleteSyncIds: [id] }, false));
        return;
      }
      // 기록을 읽는 사이에 서버 목록이 와서 상태가 바뀌었을 수 있다.
      const onServer = this.records.get(id)?.onServer ?? record.onServer;
      if (onServer) {
        await this.transport.update(toRemote(entry, entry.drawing !== null));
      } else {
        const drawing = canUploadDrawing(entry) ? entry.drawing : null;
        await this.transport.create(toRemote(entry, drawing !== null), drawing);
      }
      await this.run(async () => {
        const current = this.records.get(id);
        if (current?.pending !== "put") return;
        // 보내는 사이에 또 바뀌었으면 서버에 있다는 것만 적고 다시 보낸다.
        result.changedMeanwhile =
          this.heads.get(id)?.updatedAt !== entry.updatedAt;
        if (!result.changedMeanwhile) this.lastSyncedAt = this.now();
        await this.commit(
          {
            putSync: [
              {
                ...current,
                pending: result.changedMeanwhile ? "put" : null,
                onServer: true,
                rejected: false,
              },
            ],
          },
          false,
        );
      });
    } catch (error) {
      const failure = failureOf(error);
      // 네트워크 문제면 그대로 두고 다음에 다시 보낸다.
      if (failure === null) return;
      await this.run(async () => {
        const current = this.records.get(id);
        if (current?.pending !== "put") return;
        // missing: 서버에서 지워진 기록이다. 다음 목록을 받을 때 이 기기에서도 지워진다.
        await this.commit(
          {
            putSync: [
              { ...current, pending: null, rejected: failure === "denied" },
            ],
          },
          false,
        );
      });
    } finally {
      this.inflight.delete(id);
      if (result.changedMeanwhile) void this.flush();
    }
  }

  private async sendDelete(id: string): Promise<void> {
    this.inflight.add(id);
    try {
      await this.transport.remove(id);
      await this.run(async () => {
        if (this.records.get(id)?.pending !== "delete") return;
        this.lastSyncedAt = this.now();
        await this.commit({ deleteSyncIds: [id] }, false);
      });
    } catch {
      // 지우지 못했으면 목록에 남겨 두고 다음에 다시 시도한다.
    } finally {
      this.inflight.delete(id);
      // 지우는 사이에 같은 기록을 다시 들였으면(백업 불러오기) 이어서 올린다.
      if (this.records.get(id)?.pending === "put") void this.flush();
    }
  }

  private async fetchDrawing(id: string): Promise<void> {
    this.inflight.add(id);
    try {
      const data = await this.transport.getDrawing(id);
      await this.run(async () => {
        const record = this.records.get(id);
        if (!record?.needsDrawing) return;
        const entry = await this.store.getEntry(id);
        const usable =
          entry !== null && entry.drawing === null && isValidDrawing(data);
        await this.commit(
          {
            putEntries: usable ? [{ ...entry, drawing: data }] : [],
            putSync: [{ ...record, needsDrawing: false }],
          },
          true,
        );
      });
    } catch (error) {
      // 네트워크 문제면 다음에 다시 받는다. 거절됐으면 더 시도하지 않는다.
      if (failureOf(error) === null) return;
      await this.run(async () => {
        const record = this.records.get(id);
        if (!record?.needsDrawing) return;
        await this.commit(
          { putSync: [{ ...record, needsDrawing: false }] },
          false,
        );
      });
    } finally {
      this.inflight.delete(id);
    }
  }

  /** 변경을 저장소에 반영하고, 메모리의 요약과 화면 상태를 맞춘다. */
  private async commit(changes: Changes, notify: boolean): Promise<void> {
    const putEntries = changes.putEntries ?? [];
    const deleteEntryIds = changes.deleteEntryIds ?? [];
    // 멈춘 뒤에도 기록 자체는 잃지 않게 저장하지만, 서버 상태는 더 적지 않는다.
    // (연결을 끊은 뒤에 남은 상태가 다음 연결에서 "서버에 있던 기록"으로 오해되면 안 된다.)
    const putSync = this.stopped ? [] : (changes.putSync ?? []);
    const deleteSyncIds = this.stopped ? [] : (changes.deleteSyncIds ?? []);
    const size =
      putEntries.length +
      deleteEntryIds.length +
      putSync.length +
      deleteSyncIds.length;
    if (size > 0) {
      await this.store.apply({
        putEntries,
        deleteEntryIds,
        putSync,
        deleteSyncIds,
      });
      for (const entry of putEntries) this.heads.set(entry.id, head(entry));
      for (const id of deleteEntryIds) this.heads.delete(id);
      for (const record of putSync) this.records.set(record.id, record);
      for (const id of deleteSyncIds) this.records.delete(id);
      if (notify && putEntries.length + deleteEntryIds.length > 0) {
        this.hooks.onEntriesChanged({
          put: putEntries,
          removed: deleteEntryIds,
        });
      }
    }
    this.publish();
  }

  private now(): number {
    return this.hooks.now?.() ?? Date.now();
  }

  /** 상태가 달라졌을 때만 화면에 알린다. */
  private publish(): void {
    let pending = 0;
    let rejected = 0;
    for (const record of this.records.values()) {
      if (record.pending) pending += 1;
      if (record.rejected) rejected += 1;
    }
    const status: SyncStatus = {
      state: this.state,
      pending,
      rejected,
      unreadable: this.unreadable,
      lastSyncedAt: this.lastSyncedAt,
    };
    if (this.published && sameStatus(this.published, status)) return;
    this.published = status;
    this.hooks.onStatus(status);
  }
}
