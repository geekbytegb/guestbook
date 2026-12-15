/** 방문자가 작성 화면에서 입력한 내용. */
export interface EntryDraft {
  name: string;
  affiliation: string;
  message: string;
  /** 손글씨 PNG(data URL). 남기지 않았으면 null. */
  drawing: string | null;
}

/** 저장된 방문 기록 한 건. 입장할 때 만들어지고, 퇴장할 때 퇴장 시각이 채워진다. */
export interface Entry extends EntryDraft {
  id: string;
  /** 입장(작성) 시각 (epoch ms). */
  createdAt: number;
  /** 퇴장 시각 (epoch ms). 아직 안에 있으면 null. */
  checkedOutAt: number | null;
  /** 마지막으로 바뀐 시각 (입장·퇴장·퇴장 취소). 백업 뒤에 바뀐 기록을 가려낸다. */
  updatedAt: number;
}

export interface PinRecord {
  salt: string;
  hash: string;
  /**
   * PIN 을 해시할 때 PBKDF2 를 반복한 횟수.
   * 없으면 예전 버전에서 정한 PIN(4자리, SHA-256 한 번)이다.
   */
  iterations?: number;
}

export interface Settings {
  /** 첫 화면에 크게 표시되는 행사 이름. */
  title: string;
  /** 행사 이름 아래 안내 문구. */
  subtitle: string;
  /** 방문자에게 방명록(남긴 글 모아보기) 화면을 공개할지 여부. */
  showWall: boolean;
  /** 방문자에게 보이는 화면에서 이름의 일부를 가린다. (홍길동 → 홍*동) */
  maskNames: boolean;
  /** 방문자에게 보이는 화면에 소속을 표시한다. */
  showAffiliation: boolean;
  /** 버튼을 누를 때와 입장·퇴장을 마쳤을 때 소리를 낸다. */
  sound: boolean;
  /** 관리자 PIN. 아직 설정하지 않았으면 null. */
  pin: PinRecord | null;
  /** 마지막으로 백업 파일(JSON)을 내보낸 시각 (epoch ms). 없으면 null. */
  lastBackupAt: number | null;
  /**
   * 다른 태블릿(예: 입구·출구)과 기록을 맞추는 연결 키. 서버에 올리는 기록을 암호화하는 열쇠의 씨앗이기도 하다.
   * 연결하지 않았으면 null.
   * 이 코드를 아는 기기는 기록을 읽고 쓸 수 있으므로 화면에 그대로 띄워 두지 않는다.
   */
  syncCode: string | null;
}
