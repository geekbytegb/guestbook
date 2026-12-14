import type { Entry } from "../types.ts";

// 태블릿 여러 대(예: 입구·출구)가 같은 방문 기록을 보도록 맞추는 "연결" 기능의 자료형.
// 기록의 원본은 언제나 각 태블릿 안(IndexedDB)에 있고, 서버는 태블릿끼리 변경을 전하는 통로다.

/** 서버에 올라가는 방문 기록. 손글씨는 용량이 커서 따로 보관한다. */
export interface RemoteEntry {
  id: string;
  name: string;
  affiliation: string;
  message: string;
  /** 서버에 이 기록의 손글씨가 따로 저장되어 있는지. */
  hasDrawing: boolean;
  createdAt: number;
  checkedOutAt: number | null;
  updatedAt: number;
}

/** 서버 목록에 담겨 오는 기록. */
export interface ListedEntry extends RemoteEntry {
  /**
   * 이 기기가 보낸 변경이 아직 서버의 확인을 받지 못한 채 섞여 있다.
   * 확인되기 전에 앱이 꺼지면 그 변경은 사라질 수 있으므로, 서버에 있는 내용으로 믿으면 안 된다.
   */
  unconfirmed: boolean;
}

/** 기록 한 건이 서버와 어떤 상태인지. (기기 안에 저장되어 앱을 다시 열어도 이어진다.) */
export interface SyncRecord {
  id: string;
  /** 서버로 보내야 하는 변경. put: 새 기록·퇴장 변경, delete: 삭제. */
  pending: "put" | "delete" | null;
  /** 이 기록이 서버에 있다고 확인된 적이 있는지. */
  onServer: boolean;
  /** 서버에 손글씨가 있는데 아직 내려받지 못했다. */
  needsDrawing: boolean;
  /** 서버가 받아 주지 않았다. 이 기기에만 남아 있다. */
  rejected: boolean;
}

/** 저장소에 한 번에(전부 되거나 전부 안 되게) 반영할 변경 묶음. */
export interface Changes {
  putEntries?: Entry[];
  deleteEntryIds?: string[];
  putSync?: SyncRecord[];
  deleteSyncIds?: string[];
}

/** 기기 안 저장소. (앱에서는 IndexedDB, 테스트에서는 메모리) */
export interface SyncStore {
  listEntries(): Promise<Entry[]>;
  getEntry(id: string): Promise<Entry | null>;
  listSync(): Promise<SyncRecord[]>;
  apply(changes: Changes): Promise<void>;
}

/** 서버가 요청을 받아 주지 않은 이유. */
export type TransportFailure =
  /** 방문록이 서버에 등록되지 않았거나 닫혔다, 또는 규칙에 맞지 않는 변경이다. */
  | "denied"
  /** 바꾸려는 기록이 서버에 없다. (다른 태블릿에서 삭제됨) */
  | "missing";

export class TransportError extends Error {
  readonly failure: TransportFailure;

  constructor(failure: TransportFailure) {
    super(failure);
    this.name = "TransportError";
    this.failure = failure;
  }
}

/**
 * 서버와의 통로. (앱에서는 구글 시트 — sheet.ts, 테스트에서는 가짜 서버)
 * 요청이 거절되면 TransportError 를, 네트워크 문제면 그 밖의 오류를 던진다.
 */
export interface Transport {
  /**
   * 서버의 전체 기록 목록을 받는다. 바뀔 때마다 다시 호출된다.
   * fromServer 가 false 면 서버와 끊겨 마지막으로 본 내용이라는 뜻이다.
   * 구독이 끊기면 onError 가 한 번 호출되고 더는 오지 않는다.
   */
  subscribe(
    onData: (
      entries: ListedEntry[],
      fromServer: boolean,
      /**
       * 서버에 있지만 이 연결 키로 풀 수 없는 기록의 id. (손상됐거나 누군가 고쳐 썼다.)
       * 지워진 것이 아니므로 기기 안 기록을 지우는 근거로 삼으면 안 된다.
       */
      unreadable?: string[],
    ) => void,
    onError: (denied: boolean) => void,
  ): () => void;
  /** 새 기록을 올린다. drawing 이 있으면 손글씨도 함께 올린다. */
  create(entry: RemoteEntry, drawing: string | null): Promise<void>;
  /** 이미 있는 기록의 내용을 바꾼다(퇴장·퇴장 취소). 수정 시각이 커져야 하고, 손글씨 유무는 그대로 둔다. */
  update(entry: RemoteEntry): Promise<void>;
  remove(id: string): Promise<void>;
  /** 손글씨를 내려받는다. 없으면 null. */
  getDrawing(id: string): Promise<string | null>;
  /** 서버의 최신 목록을 지금 한 번 확인한다. (주기적으로 물어보는 통로에서만 뜻이 있다.) */
  refresh?(): void;
}

export type SyncState =
  /** 서버의 목록을 아직 받지 못했다. */
  | "connecting"
  /** 서버와 이어져 있다. */
  | "online"
  /** 서버와 끊겼다. 변경은 기기에 쌓아 두었다가 이어지면 보낸다. */
  | "offline"
  /** 방문록이 서버에 등록되지 않았거나 닫혔다. */
  | "denied";

export interface SyncStatus {
  state: SyncState;
  /** 아직 서버로 보내지 못한 변경 수. */
  pending: number;
  /** 서버가 받아 주지 않아 이 기기에만 있는 기록 수. */
  rejected: number;
  /** 서버에 있지만 이 연결 키로 풀 수 없는 기록 수. (손상됐거나 누군가 고쳐 썼다.) */
  unreadable: number;
  /** 마지막으로 서버와 내용이 맞춰진 시각. */
  lastSyncedAt: number | null;
}

/** 화면에 보여 줄 연결 상태. off: 다른 태블릿과 연결해 쓰지 않는다. */
export type LinkState = "off" | SyncState;

/** 서버에서 온 변경으로 기기 안 기록이 바뀌었을 때 화면에 알리는 내용. */
export interface EntriesChange {
  put: Entry[];
  removed: string[];
}
