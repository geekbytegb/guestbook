import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntry, withCheckout } from "../src/entries.ts";
import { SyncEngine } from "../src/sync/engine.ts";
import { createSheetTransport } from "../src/sync/sheet.ts";
import { sheetToken } from "../src/sync/token.ts";
import { loadScript } from "./support/fake-google.mjs";
import { MemoryStore } from "./support/fake-sync.mjs";

// 태블릿의 연결 엔진 + 시트 통로 + 시트의 스크립트를 한데 이어 돌린다.
// (구글의 서버와 네트워크만 가짜다. tests/support/fake-google.mjs)

const T0 = 1_800_000_000_000;
const PNG = "data:image/png;base64,";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(3);
  }
  assert.fail(`기다려도 되지 않았다: ${what}`);
}

let sequence = 0;
function visitor(name, extra = {}) {
  sequence += 1;
  return createEntry(
    { name, affiliation: "", message: "", drawing: extra.drawing ?? null },
    T0 + sequence * 1000,
    extra.id ?? `v${sequence}`,
  );
}

/** 시트 하나와, 거기에 연결하는 태블릿들. 테스트가 끝나면 태블릿을 모두 멈춘다. */
function venue(t) {
  const sheet = loadScript();
  const devices = [];
  t.after(() => Promise.all(devices.map((device) => device.engine.stop())));
  const site = {
    sheet,
    code: sheet.issueKey(),
    get table() {
      return sheet.book.getSheetByName("방문록");
    },
    names: () => site.table.rows(2).map((row) => row[1]),
    /** 태블릿 한 대. store 를 넘기면 "앱을 다시 켠" 태블릿이 된다. */
    async tablet(code = site.code, store = new MemoryStore()) {
      const device = {
        store,
        online: true,
        /** 다음 요청은 시트에 반영되지만 대답이 태블릿에 닿지 않는다. */
        loseAnswer: false,
        requests: 0,
        status: null,
        ids: () => [...store.entries.keys()].sort(),
        entry: (id) => store.entries.get(id) ?? null,
      };
      const post = async (body) => {
        await sleep(1);
        if (!device.online) throw new Error("offline");
        device.requests += 1;
        const answer = sheet.post(body);
        if (device.loseAnswer) {
          device.loseAnswer = false;
          throw new Error("대답을 받지 못함");
        }
        return answer;
      };
      device.engine = new SyncEngine(
        store,
        createSheetTransport(post, await sheetToken(code), 8),
        {
          onEntriesChanged() {},
          onStatus(status) {
            device.status = status;
          },
        },
      );
      device.engine.start();
      devices.push(device);
      return device;
    },
  };
  return site;
}

const online = (...devices) =>
  until(
    () => devices.every((device) => device.status?.state === "online"),
    "시트에 연결됨",
  );

test("입구 태블릿 두 대와 출구 태블릿 한 대가 같은 표를 쓴다", async (t) => {
  const site = venue(t);
  const [gateA, gateB, exit] = await Promise.all([
    site.tablet(),
    site.tablet(),
    site.tablet(),
  ]);
  await online(gateA, gateB, exit);

  // 두 입구에서 동시에 입장한다.
  const kim = visitor("김하나");
  const lee = visitor("이둘", { drawing: `${PNG}iVBORw0KGgo=` });
  await Promise.all([gateA.engine.save([kim]), gateB.engine.save([lee])]);
  await until(
    () => [gateA, gateB, exit].every((device) => device.ids().length === 2),
    "세 태블릿 모두 두 사람을 본다",
  );
  assert.deepEqual(site.names(), ["김하나", "이둘"]);

  // 다른 입구에서 남긴 손글씨도 출구에 도착한다.
  await until(() => exit.entry(lee.id)?.drawing === lee.drawing, "손글씨 도착");

  // 출구에서 퇴장하면 두 입구와 표에 반영된다.
  const left = withCheckout(exit.entry(kim.id), T0 + 600_000, T0 + 600_000);
  await exit.engine.save([left]);
  await until(
    () =>
      [gateA, gateB].every(
        (device) => device.entry(kim.id)?.checkedOutAt === T0 + 600_000,
      ),
    "입구 태블릿에 퇴장이 보인다",
  );
  assert.deepEqual(
    site.table.rows(7).map((row) => row[6]),
    ["퇴장", "입장 중"],
  );
  // 손글씨는 올린 태블릿에 그대로 남아 있다.
  assert.equal(gateB.entry(lee.id).drawing, lee.drawing);
  for (const device of [gateA, gateB, exit]) {
    assert.equal(device.status.pending, 0);
    assert.equal(device.status.rejected, 0);
  }
});

test("세 태블릿이 한꺼번에 몰려 써도 한 건도 빠지거나 겹치지 않는다", async (t) => {
  const site = venue(t);
  const devices = await Promise.all([
    site.tablet(),
    site.tablet(),
    site.tablet(),
  ]);
  await online(...devices);

  const all = [];
  await Promise.all(
    devices.flatMap((device, index) =>
      Array.from({ length: 12 }, (_, turn) => {
        const entry = visitor(`방문자 ${index}-${turn}`);
        all.push(entry.id);
        return device.engine.save([entry]);
      }),
    ),
  );
  await until(
    () => devices.every((device) => device.ids().length === 36),
    "세 태블릿 모두 36건",
  );
  assert.equal(site.table.rows(10).length, 36);
  assert.deepEqual(
    site.table
      .rows(10)
      .map((row) => row[9])
      .sort(),
    [...all].sort(),
  );
  // 번호는 1부터 빠짐없이 이어진다.
  assert.deepEqual(
    site.table.rows(1).map((row) => row[0]),
    Array.from({ length: 36 }, (_, index) => index + 1),
  );
});

test("와이파이가 끊긴 입구의 입장은 태블릿에 남았다가, 이어지면 표에 올라간다", async (t) => {
  const site = venue(t);
  const [gate, exit] = await Promise.all([site.tablet(), site.tablet()]);
  await online(gate, exit);

  gate.online = false;
  await until(() => gate.status.state === "offline", "끊김 표시");
  const kim = visitor("김하나");
  await gate.engine.save([kim]);
  await sleep(40);
  assert.deepEqual(gate.ids(), [kim.id]);
  assert.equal(gate.status.pending, 1);
  assert.deepEqual(exit.ids(), []);
  assert.deepEqual(site.names(), []);

  gate.online = true;
  await until(() => exit.ids().length === 1, "출구에 도착");
  await until(() => gate.status.pending === 0, "보낼 것이 없음");
  assert.deepEqual(site.names(), ["김하나"]);
});

test("시트에는 반영됐는데 대답을 못 받은 변경을 다시 보내도 겹치거나 거절되지 않는다", async (t) => {
  const site = venue(t);
  const gate = await site.tablet();
  await online(gate);

  gate.loseAnswer = true;
  const kim = visitor("김하나");
  await gate.engine.save([kim]);
  await until(
    () => gate.status.pending === 0 && gate.status.state === "online",
    "다시 보냄",
  );
  assert.deepEqual(site.names(), ["김하나"]);
  assert.equal(gate.status.rejected, 0);

  // 퇴장도 마찬가지다.
  gate.loseAnswer = true;
  await gate.engine.save([
    withCheckout(gate.entry(kim.id), T0 + 600_000, T0 + 600_000),
  ]);
  await until(
    () => gate.status.pending === 0 && gate.status.state === "online",
    "다시 보냄",
  );
  assert.equal(site.table.rows(7)[0][6], "퇴장");
  assert.equal(gate.status.rejected, 0);
  assert.equal(site.table.rows(1).length, 1);
});

test("한 태블릿에서 지우면 다른 태블릿과 표에서도 지워진다", async (t) => {
  const site = venue(t);
  const [gate, exit] = await Promise.all([site.tablet(), site.tablet()]);
  const kim = visitor("김하나", { drawing: `${PNG}AAAA` });
  const lee = visitor("이둘");
  await gate.engine.save([kim, lee]);
  await until(() => exit.ids().length === 2, "출구에 도착");

  await exit.engine.remove([kim.id]);
  await until(() => gate.ids().length === 1, "입구에서도 지워짐");
  assert.deepEqual(gate.ids(), [lee.id]);
  assert.deepEqual(site.names(), ["이둘"]);
  assert.deepEqual(
    site.sheet.book
      .getSheetByName("손글씨")
      .rows(1)
      .filter((row) => row[0] !== ""),
    [],
  );
});

test("연결 키가 다르면 표에 닿지 못하고, 태블릿의 기록은 그대로 남는다", async (t) => {
  const site = venue(t);
  const gate = await site.tablet();
  const kim = visitor("김하나");
  await gate.engine.save([kim]);
  await until(() => site.names().length === 1, "표에 올라감");

  // 다른 시트에서 받은(또는 예전) 키를 넣은 태블릿
  const stranger = await site.tablet(loadScript().issueKey());
  const park = visitor("박셋");
  await stranger.engine.save([park]);
  await until(() => stranger.status?.state === "denied", "거절됨");
  assert.deepEqual(stranger.ids(), [park.id]);
  assert.deepEqual(site.names(), ["김하나"]);

  // 시트에서 키를 새로 만들면 지금까지 쓰던 태블릿도 끊기지만, 기록은 지워지지 않는다.
  site.sheet.issueKey();
  await until(() => gate.status.state === "denied", "예전 키가 거절됨");
  await gate.engine.tick();
  await sleep(40);
  assert.equal(gate.status.state, "denied");
  assert.deepEqual(gate.ids(), [kim.id]);
  assert.equal(gate.status.rejected, 0);
});

test("표 시트가 통째로 없어져도 태블릿은 기록을 지우지 않는다", async (t) => {
  const site = venue(t);
  const gate = await site.tablet();
  const kim = visitor("김하나");
  await gate.engine.save([kim]);
  await until(() => site.names().length === 1, "표에 올라감");

  site.sheet.book.removeSheet("방문록");
  // (스크립트는 표를 확인한 결과를 20초 동안 기억한다. 그 시간이 지난 것으로 친다.)
  site.sheet.cache.clear();
  await until(() => gate.status.state === "denied", "연결 확인 필요");
  assert.deepEqual(gate.ids(), [kim.id]);

  // 메뉴의 "표 다시 정리"가 빈 표를 새로 만든다. 예전 키로는 이 빈 표를 볼 수 없어야 한다.
  // (보게 되면 "기록이 모두 지워졌다"고 여겨 태블릿의 기록을 지운다.)
  site.sheet.script.rebuildTable();
  assert.match(site.sheet.ui.alerts.at(-1), /새로 만들었습니다/);
  await gate.engine.tick();
  await sleep(40);
  assert.equal(gate.status.state, "denied");
  assert.deepEqual(gate.ids(), [kim.id]);
  assert.deepEqual(site.names(), []);

  // 새 키를 넣으면(앱은 이때 예전 연결 상태를 비운다) 태블릿이 가진 기록을 새 표에 올린다.
  await gate.engine.stop();
  gate.store.sync.clear();
  const again = await site.tablet(site.sheet.issueKey(), gate.store);
  await until(() => site.names().length === 1, "새 표에 다시 올라감");
  assert.deepEqual(again.ids(), [kim.id]);
});

test("시트에서 행을 손으로 지우면 태블릿에서도 지워진다", async (t) => {
  const site = venue(t);
  const [gate, exit] = await Promise.all([site.tablet(), site.tablet()]);
  await gate.engine.save([visitor("김하나"), visitor("이둘")]);
  await until(() => exit.ids().length === 2, "출구에 도착");

  site.table.getRange(2, 1, 1, 11).clearContent();
  // (실제로는 길게는 20초 뒤에 알아챈다. 그 시간이 지난 것으로 친다.)
  site.sheet.cache.clear();
  await until(
    () => gate.ids().length === 1 && exit.ids().length === 1,
    "두 태블릿에서 지워짐",
  );
  assert.equal(gate.entry(gate.ids()[0]).name, "이둘");
});

test("앱을 껐다 켜도 보내지 못한 변경을 이어서 보낸다", async (t) => {
  const site = venue(t);
  const gate = await site.tablet();
  await online(gate);
  gate.online = false;
  await until(() => gate.status.state === "offline", "끊김");
  const kim = visitor("김하나");
  await gate.engine.save([kim]);
  await gate.engine.stop();

  const reopened = await site.tablet(site.code, gate.store);
  await until(() => site.names().length === 1, "표에 올라감");
  await until(() => reopened.status.pending === 0, "보낼 것이 없음");
  assert.deepEqual(reopened.ids(), [kim.id]);
});

test("표가 그대로인 동안에는 목록을 다시 내려받지 않는다", async (t) => {
  const site = venue(t);
  const gate = await site.tablet();
  await gate.engine.save([visitor("김하나")]);
  await until(
    () => gate.status?.pending === 0 && gate.status.state === "online",
    "맞춰짐",
  );

  const sizes = [];
  const post = site.sheet.post;
  site.sheet.post = (body) => {
    const answer = post(body);
    sizes.push(Array.isArray(answer.entries));
    return answer;
  };
  const before = gate.requests;
  await until(() => gate.requests >= before + 5, "몇 번 더 확인");
  assert.ok(sizes.length >= 4);
  assert.ok(sizes.every((included) => included === false));
});
