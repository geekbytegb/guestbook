import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntry, withCheckout } from "../src/entries.ts";
import { MAX_REMOTE_DRAWING } from "../src/sync/remote.ts";
import {
  FakeServer,
  MemoryStore,
  settle,
  tablet,
} from "./support/fake-sync.mjs";

// 입구 태블릿과 출구 태블릿이 같은 서버에 연결된 상황을 흉내 낸다.

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const T0 = 1_800_000_000_000;
const MINUTE = 60_000;

function visitor(id, name, at = T0, extra = {}) {
  return createEntry(
    { name, affiliation: "", message: "", drawing: null, ...extra },
    at,
    id,
  );
}

test("입구에서 입장한 사람이 출구 태블릿에 보이고, 출구에서 퇴장하면 입구에도 반영된다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await settle(gate, exit);

  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate, exit);
  assert.equal(exit.entry("v1")?.name, "홍길동");
  assert.equal(exit.entry("v1")?.checkedOutAt, null);
  // 출구 화면에 새 기록이 왔다고 알렸다.
  assert.deepEqual(
    exit.changes.flatMap((change) => change.put.map((entry) => entry.id)),
    ["v1"],
  );

  const out = withCheckout(
    exit.entry("v1"),
    T0 + 30 * MINUTE,
    T0 + 30 * MINUTE,
  );
  await exit.engine.save([out]);
  await settle(gate, exit);
  assert.equal(gate.entry("v1")?.checkedOutAt, T0 + 30 * MINUTE);
  assert.equal(server.entries.get("v1").checkedOutAt, T0 + 30 * MINUTE);

  assert.equal(gate.status.state, "online");
  assert.equal(gate.status.pending, 0);
  assert.equal(exit.status.pending, 0);
});

test("출구 태블릿의 시계가 느려도 퇴장이 입구에 반영된다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([visitor("v1", "홍길동", T0)]);
  await settle(gate, exit);

  // 출구 태블릿의 시계가 5분 느리다: 퇴장 시각이 입장보다 앞선 것처럼 찍힌다.
  const slow = T0 - 5 * MINUTE;
  await exit.engine.save([withCheckout(exit.entry("v1"), slow, slow)]);
  await settle(gate, exit);

  assert.notEqual(gate.entry("v1")?.checkedOutAt, null);
  assert.deepEqual(gate.entry("v1"), exit.entry("v1"));
});

test("관리자가 퇴장을 취소하면 다른 태블릿에서도 다시 입장 중이 된다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate, exit);
  await exit.engine.save([
    withCheckout(exit.entry("v1"), T0 + 1000, T0 + 1000),
  ]);
  await settle(gate, exit);

  await gate.engine.save([withCheckout(gate.entry("v1"), null, T0 + 2000)]);
  await settle(gate, exit);
  assert.equal(exit.entry("v1")?.checkedOutAt, null);
});

test("손글씨는 따로 전해지고, 너무 큰 손글씨는 그 태블릿에만 남는다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  const huge = `data:image/png;base64,${"A".repeat(MAX_REMOTE_DRAWING)}`;
  await gate.engine.save([
    visitor("small", "김민준", T0, { drawing: PNG }),
    visitor("huge", "이서연", T0 + 1, { drawing: huge }),
  ]);
  await settle(gate, exit);

  assert.equal(exit.entry("small")?.drawing, PNG);
  assert.equal(exit.record("small")?.needsDrawing, false);
  // 큰 손글씨: 기록은 전해지지만 그림은 올라가지 않는다. 입구 태블릿에는 그대로 있다.
  assert.equal(exit.entry("huge")?.name, "이서연");
  assert.equal(exit.entry("huge")?.drawing, null);
  assert.equal(server.drawings.has("huge"), false);
  assert.equal(gate.entry("huge")?.drawing, huge);
});

test("퇴장 변경을 받아도 이미 받아 둔 손글씨는 지워지지 않는다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([visitor("v1", "김민준", T0, { drawing: PNG })]);
  await settle(gate, exit);
  await exit.engine.save([
    withCheckout(exit.entry("v1"), T0 + 1000, T0 + 1000),
  ]);
  await settle(gate, exit);

  assert.equal(gate.entry("v1")?.drawing, PNG);
  assert.equal(exit.entry("v1")?.drawing, PNG);
});

test("끊긴 동안의 입장·퇴장은 기기에 쌓였다가 다시 이어지면 전해진다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await settle(gate, exit);

  gate.client.goOffline();
  await settle(gate);
  assert.equal(gate.status.state, "offline");
  await gate.engine.save([
    visitor("v1", "홍길동"),
    visitor("v2", "김민준", T0 + 1),
  ]);
  await settle(gate, exit);
  assert.equal(gate.status.pending, 2);
  assert.deepEqual(exit.ids(), []);

  gate.client.goOnline();
  await settle(gate, exit);
  assert.deepEqual(exit.ids(), ["v1", "v2"]);
  assert.equal(gate.status.state, "online");
  assert.equal(gate.status.pending, 0);
});

test("보낸 기록이 확인되기 전에 앱이 꺼져도 기록을 잃지 않고 다시 보낸다", async () => {
  const server = new FakeServer();
  const store = new MemoryStore();
  const before = tablet(server, store);
  await settle(before);

  // 와이파이가 끊긴 채 입장을 받는다. 변경은 메모리에만 쌓여 있다.
  before.client.goOffline();
  await before.engine.save([visitor("v1", "홍길동")]);
  await settle(before);
  // 아직 서버가 확인하지 않았으므로 "서버에 있다"고 적으면 안 된다.
  assert.equal(before.record("v1")?.onServer, false);
  assert.equal(before.record("v1")?.pending, "put");

  // 그 상태로 앱이 꺼진다: 메모리에 쌓인 변경은 사라진다.
  before.client.crash();
  await before.engine.stop();
  assert.equal(server.entries.size, 0);

  // 다시 켠다. 서버 목록에 없다고 해서 지우면 안 되고, 다시 올려야 한다.
  const after = tablet(server, store);
  await settle(after);
  assert.equal(after.entry("v1")?.name, "홍길동");
  assert.equal(server.entries.get("v1")?.name, "홍길동");
  assert.equal(after.record("v1")?.onServer, true);
});

test("다른 태블릿에서 지운 기록은 이 태블릿에서도 지워진다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([
    visitor("v1", "홍길동"),
    visitor("v2", "김민준", T0 + 1),
  ]);
  await settle(gate, exit);

  await gate.engine.remove(["v1"]);
  await settle(gate, exit);
  assert.deepEqual(exit.ids(), ["v2"]);
  assert.equal(server.entries.has("v1"), false);
  assert.equal(gate.record("v1"), null);
  assert.deepEqual(
    exit.changes.flatMap((change) => change.removed),
    ["v1"],
  );
});

test("태블릿이 꺼져 있는 동안 지워진 기록도 다시 켜면 지워진다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const store = new MemoryStore();
  const exit = tablet(server, store);
  await gate.engine.save([
    visitor("v1", "홍길동"),
    visitor("v2", "김민준", T0 + 1),
  ]);
  await settle(gate, exit);

  exit.client.crash();
  await exit.engine.stop();
  await gate.engine.remove(["v1"]);
  await settle(gate);

  const restarted = tablet(server, store);
  await settle(gate, restarted);
  assert.deepEqual(restarted.ids(), ["v2"]);
});

test("삭제가 이긴다: 한쪽에서 지운 기록은 다른 쪽의 퇴장으로 되살아나지 않는다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate, exit);

  // 출구 태블릿이 끊긴 사이, 관리자는 입구에서 기록을 지우고 방문자는 출구에서 퇴장한다.
  exit.client.goOffline();
  await gate.engine.remove(["v1"]);
  await exit.engine.save([
    withCheckout(exit.entry("v1"), T0 + 1000, T0 + 1000),
  ]);
  await settle(gate, exit);

  exit.client.goOnline();
  await settle(gate, exit);
  assert.equal(server.entries.has("v1"), false);
  assert.equal(gate.entry("v1"), null);
  assert.equal(exit.entry("v1"), null);
  assert.equal(exit.status.pending, 0);
});

test("이 태블릿에서 지운 기록은 서버에서 지워지기 전에 다시 들어오지 않는다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate, exit);

  gate.client.goOffline();
  await gate.engine.remove(["v1"]);
  // 끊긴 동안 다른 태블릿이 그 기록을 바꿔도
  await exit.engine.save([
    withCheckout(exit.entry("v1"), T0 + 1000, T0 + 1000),
  ]);
  await settle(gate, exit);
  assert.equal(gate.entry("v1"), null);

  gate.client.goOnline();
  await settle(gate, exit);
  assert.equal(gate.entry("v1"), null);
  assert.equal(exit.entry("v1"), null);
  assert.equal(server.entries.has("v1"), false);
});

test("이미 기록이 있는 두 태블릿을 연결하면 기록이 합쳐진다", async () => {
  const server = new FakeServer();
  const first = new MemoryStore();
  const second = new MemoryStore();
  await first.apply({ putEntries: [visitor("a", "홍길동")] });
  await second.apply({ putEntries: [visitor("b", "김민준", T0 + 1)] });

  const gate = tablet(server, first);
  const exit = tablet(server, second);
  await settle(gate, exit);

  assert.deepEqual(gate.ids(), ["a", "b"]);
  assert.deepEqual(exit.ids(), ["a", "b"]);
  assert.deepEqual([...server.entries.keys()].sort(), ["a", "b"]);
});

test("방문록이 서버에 등록되지 않았으면 아무것도 보내거나 지우지 않고, 등록되면 이어진다", async () => {
  const server = new FakeServer();
  server.open = false;
  const store = new MemoryStore();
  await store.apply({ putEntries: [visitor("a", "홍길동")] });
  const gate = tablet(server, store);
  await settle(gate);

  assert.equal(gate.status.state, "denied");
  await gate.engine.save([visitor("b", "김민준", T0 + 1)]);
  await settle(gate);
  assert.deepEqual(gate.ids(), ["a", "b"]);
  assert.equal(server.entries.size, 0);
  assert.equal(gate.status.rejected, 0);

  // 관리자가 코드를 등록한 뒤, 주기 점검(tick)에서 다시 이어진다.
  server.open = true;
  await gate.engine.tick();
  await settle(gate);
  assert.equal(gate.status.state, "online");
  assert.deepEqual([...server.entries.keys()].sort(), ["a", "b"]);
});

test("서버가 받아 주지 않은 기록은 기기에 남고, 다시 연결할 때 한 번 더 보낸다", async () => {
  const server = new FakeServer();
  server.rejectIds.add("bad");
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([
    visitor("bad", "홍길동"),
    visitor("ok", "김민준", T0 + 1),
  ]);
  await settle(gate, exit);

  assert.equal(gate.entry("bad")?.name, "홍길동");
  assert.equal(gate.status.rejected, 1);
  assert.equal(gate.status.pending, 0);
  assert.deepEqual(exit.ids(), ["ok"]);

  // 거절된 채로 서버 목록이 여러 번 와도 지워지거나 끝없이 다시 보내지 않는다.
  await exit.engine.save([visitor("other", "이서연", T0 + 2)]);
  await settle(gate, exit);
  assert.equal(gate.entry("bad")?.name, "홍길동");
  assert.equal(gate.status.rejected, 1);

  // 문제가 풀린 뒤 연결을 다시 맺으면 올라간다.
  server.rejectIds.clear();
  gate.client.goOffline();
  gate.client.listener?.onError(false);
  gate.client.listener = null;
  gate.client.goOnline();
  await gate.engine.tick();
  await settle(gate, exit);
  assert.equal(gate.status.rejected, 0);
  assert.deepEqual(exit.ids(), ["bad", "ok", "other"]);
});

test("두 태블릿이 같은 기록을 동시에 바꿔도 같은 내용으로 맞춰진다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate, exit);

  gate.client.goOffline();
  exit.client.goOffline();
  await gate.engine.save([
    withCheckout(gate.entry("v1"), T0 + 1000, T0 + 1000),
  ]);
  await exit.engine.save([
    withCheckout(exit.entry("v1"), T0 + 5000, T0 + 5000),
  ]);
  await settle(gate, exit);

  gate.client.goOnline();
  exit.client.goOnline();
  await settle(gate, exit);

  // 나중에 바꾼 쪽(출구)이 남는다.
  assert.equal(server.entries.get("v1").checkedOutAt, T0 + 5000);
  assert.deepEqual(gate.entry("v1"), exit.entry("v1"));
  assert.equal(gate.status.pending + exit.status.pending, 0);
  assert.equal(gate.status.rejected + exit.status.rejected, 0);
});

test("연결을 끝낸 뒤에는 서버 상태를 더 적지 않지만 기록은 계속 저장된다", async () => {
  const server = new FakeServer();
  const store = new MemoryStore();
  const gate = tablet(server, store);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate);

  await gate.engine.stop();
  store.sync.clear(); // 연결을 끊으면서 연결 상태를 비웠다.
  await gate.engine.save([visitor("v2", "김민준", T0 + 1)]);
  await settle(gate);

  assert.equal(store.entries.has("v2"), true);
  assert.equal(store.sync.size, 0);
  assert.equal(server.entries.has("v2"), false);
});

test("연결을 끊었다가 다시 연결해도(연결 상태를 비운 뒤) 기록이 지워지거나 겹치지 않는다", async () => {
  const server = new FakeServer();
  const store = new MemoryStore();
  const first = tablet(server, store);
  await first.engine.save([
    visitor("v1", "홍길동"),
    visitor("v2", "김민준", T0 + 1),
  ]);
  await settle(first);
  await first.engine.stop();
  first.client.crash();
  store.sync.clear();

  const again = tablet(server, store);
  await settle(again);
  assert.deepEqual(again.ids(), ["v1", "v2"]);
  assert.equal(server.entries.size, 2);
  assert.equal(again.status.pending, 0);
  assert.equal(again.status.rejected, 0);
});

test("서버의 기록이 암호를 풀 수 없게 바뀌어도 태블릿의 기록은 지워지지 않는다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  await gate.engine.save([
    visitor("v1", "홍길동"),
    visitor("v2", "김민준", T0 + 1),
  ]);
  await settle(gate, exit);
  assert.equal(gate.status.unreadable, 0);

  // 연결 키를 모르는 누군가 서버의 v1 을 엉뚱한 내용으로 덮어썼다.
  server.garbled.add("v1");
  server.broadcast();
  await settle(gate, exit);

  // "서버에서 지워졌다"고 보지 않는다. 두 태블릿 모두 기록을 그대로 가지고 있고, 관리자에게 알린다.
  assert.deepEqual(gate.ids(), ["v1", "v2"]);
  assert.deepEqual(exit.ids(), ["v1", "v2"]);
  assert.equal(gate.entry("v1").name, "홍길동");
  assert.equal(gate.status.unreadable, 1);
  assert.equal(exit.status.unreadable, 1);
  assert.equal(gate.status.state, "online");

  // 그 기록을 태블릿에서 바꾸면(퇴장) 올바른 암호문으로 다시 덮어쓴다.
  await exit.engine.save([
    withCheckout(exit.entry("v1"), T0 + MINUTE, T0 + MINUTE),
  ]);
  await settle(gate, exit);
  assert.equal(server.garbled.has("v1"), false);
  assert.equal(gate.entry("v1").checkedOutAt, T0 + MINUTE);
  assert.equal(gate.status.unreadable, 0);
  assert.equal(exit.status.unreadable, 0);
  assert.equal(gate.status.pending + exit.status.pending, 0);
});

test("끊긴 동안 지운 기록을 백업에서 다시 불러오면, 이어진 뒤에도 사라지지 않는다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  const exit = tablet(server);
  const original = visitor("v1", "홍길동");
  await gate.engine.save([original]);
  await settle(gate, exit);

  // 와이파이가 끊긴 동안 실수로 지웠다가, 백업 파일에서 다시 불러왔다.
  gate.client.goOffline();
  await gate.engine.remove(["v1"]);
  await settle(gate);
  await gate.engine.save([{ ...original, updatedAt: T0 + MINUTE }]);
  await settle(gate);
  assert.deepEqual(gate.ids(), ["v1"]);

  gate.client.goOnline();
  await settle(gate, exit);
  assert.deepEqual(gate.ids(), ["v1"]);
  assert.equal(server.entries.has("v1"), true);
  assert.deepEqual(exit.ids(), ["v1"]);
  assert.equal(gate.status.pending, 0);
  assert.equal(gate.status.rejected, 0);
});

test("지우는 요청이 서버에 가기 전에(연결 직후) 다시 불러온 기록도 사라지지 않는다", async () => {
  const server = new FakeServer();
  const store = new MemoryStore();
  const first = tablet(server, store);
  const original = visitor("v1", "홍길동");
  await first.engine.save([original]);
  await settle(first);
  await first.engine.stop();
  first.client.crash();

  // 앱을 다시 켜자마자(서버 목록을 받기 전에) 지웠다가 다시 불러왔다.
  const again = tablet(server, store);
  await again.engine.remove(["v1"]);
  await again.engine.save([{ ...original, updatedAt: T0 + MINUTE }]);
  await settle(again);
  assert.deepEqual(again.ids(), ["v1"]);
  assert.equal(server.entries.get("v1")?.updatedAt, T0 + MINUTE);
  assert.equal(again.status.pending, 0);
  assert.equal(again.status.rejected, 0);
});

test("풀 수 없는 기록이 서버에서 지워지면, 그때는 태블릿에서도 지운다", async () => {
  const server = new FakeServer();
  const gate = tablet(server);
  await gate.engine.save([visitor("v1", "홍길동")]);
  await settle(gate);

  server.garbled.add("v1");
  server.broadcast();
  await settle(gate);
  assert.deepEqual(gate.ids(), ["v1"]);

  server.remove("v1");
  server.broadcast();
  await settle(gate);
  assert.deepEqual(gate.ids(), []);
  assert.equal(gate.status.unreadable, 0);
});
