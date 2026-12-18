import test from "node:test";
import assert from "node:assert/strict";
import { workshop } from "./support/workshop.mjs";
import { randomBytes } from "node:crypto";
import vm from "node:vm";
const png = "data:image/png;base64,iVBORw0KGgo" + "a".repeat(120000);
function setup() {
  const sheet = workshop();
  vm.runInContext(
    'Date.now=()=>Date.parse("2026-12-18T11:00:00+09:00")',
    sheet.script,
  );
  function api(role) {
    const password = sheet.properties.get(role.toUpperCase() + "_PASSWORD");
    const { token } = sheet.call({ v: 2, op: "login", role, password });
    assert.ok(token);
    return (op = "read", args = {}) =>
      sheet.call({ v: 2, op, role, token, ...args });
  }
  const kiosk = api("kiosk"),
    admin = api("admin");
  const sign = (action, last = 0, extra = {}) => {
    const args = {
      id: "P01",
      png,
      action,
      last,
      key: randomBytes(16).toString("hex"),
      ...(action === "enter"
        ? { mediaConsent: true, mediaNotice: kiosk().mediaNotice }
        : {}),
      ...extra,
    };
    if (["enter", "leave", "exit"].includes(action)) {
      const { code } = kiosk("prepare", args);
      if (code) sheet.call({ v: 2, op: "reason", code, reason: "테스트 사유" });
    }
    return kiosk("sign", args);
  };
  return { sheet, kiosk, admin, sign, api };
}
test("관리자와 키오스크 권한 분리, 세션 복원 및 비밀번호 교체", () => {
  const { sheet, kiosk, admin } = setup();
  assert.deepEqual(kiosk().people[0].roles, ["파트너", "멤버"]);
  assert.deepEqual(
    sheet.call({
      v: 2,
      op: "login",
      role: "admin",
      password: sheet.properties.get("KIOSK_PASSWORD"),
    }),
    { ok: false, error: "password" },
  );
  assert.equal(
    kiosk("configure", { meal: "lunch", value: true }).error,
    "denied",
  );
  assert.equal(kiosk("read", { role: "admin" }).error, "expired");
  assert.equal(kiosk("signature").error, "denied");
  assert.equal(kiosk().events, undefined);
  assert.ok(admin("logout").ok);
  assert.equal(admin().error, "expired");
  sheet.properties.set("KIOSK_PASSWORD", "rotated");
  assert.equal(kiosk().error, "expired");
});
test("키오스크 잠금은 기존 비밀번호를 다시 확인하고 해당 세션만 종료한다", () => {
  const { sheet, admin, kiosk, api } = setup();
  const second = api("kiosk");
  const password = sheet.properties.get("KIOSK_PASSWORD");
  assert.equal(kiosk("logout").error, "denied");
  assert.equal(kiosk("lock").error, "password");
  assert.equal(
    kiosk("lock", { password: sheet.properties.get("ADMIN_PASSWORD") }).error,
    "password",
  );
  assert.equal(kiosk("lock", { password: "wrong" }).error, "password");
  assert.ok(kiosk().ok);
  assert.equal(admin("lock", { password }).error, "denied");
  assert.deepEqual(kiosk("lock", { password }), { ok: true });
  assert.equal(kiosk().error, "expired");
  assert.equal(kiosk("lock", { password }).error, "expired");
  assert.ok(second().ok);
  assert.ok(admin().ok);
  assert.ok(api("kiosk")().ok);
});
test("숫자 비밀번호의 앞자리 0을 보존하며 잠금에도 로그인 시도 제한을 적용한다", () => {
  const { sheet, api } = setup();
  const password = "001234";
  sheet.properties.set("KIOSK_PASSWORD", password);
  const kiosk = api("kiosk");
  assert.equal(kiosk("lock", { password: "1234" }).error, "password");
  for (let i = 1; i < 8; i++)
    assert.equal(kiosk("lock", { password: "9999" }).error, "password");
  assert.equal(kiosk("lock", { password }).error, "limited");
  assert.ok(kiosk().ok);
  sheet.cache.delete("KIOSK_SESSIONS_attempts");
  assert.ok(kiosk("lock", { password }).ok);
});
test("한국 시각 입퇴장 앞뒤 10분, 날짜 경계와 관리자 시간 설정", () => {
  const { sheet, admin, kiosk } = setup();
  const schedule = kiosk().schedule;
  assert.deepEqual(schedule, { start: "11:00", end: "20:00" });
  const label = (a, t) =>
    sheet.script.reasonLabel(
      a,
      schedule,
      Date.parse("2026-12-20T" + t + ":00+09:00"),
    );
  for (const [action, times] of [
    ["enter", ["10:49", "10:50", "11:10", "11:11"]],
    ["exit", ["19:49", "19:50", "20:10", "20:11"]],
  ]) {
    assert.deepEqual(
      times.map((t) => !!label(action, t)),
      [true, false, false, true],
    );
  }
  assert.equal(label("back", "15:00"), "");
  assert.equal(label("leave", "11:00"), "외출");
  assert.equal(
    sheet.script.reasonLabel(
      "enter",
      schedule,
      Date.parse("2026-12-19T11:00:00+09:00"),
    ),
    "이른 입장",
  );
  assert.equal(
    admin("configure", { schedule: { start: "23:00", end: "10:00" } }).error,
    "hours",
  );
  assert.ok(
    admin("configure", { schedule: { start: "12:00", end: "19:00" } }).ok,
  );
  assert.equal(kiosk().schedule.start, "12:00");
});
test("QR 단일 제출, 기기와 동작 제한, 만료·취소, 사유와 원본 서명 분리", () => {
  const { sheet, admin, kiosk, api } = setup();
  vm.runInContext(
    'Date.now=()=>Date.parse("2026-12-18T11:00:00+09:00")',
    sheet.script,
  );
  const args = {
    action: "enter",
    id: "P01",
    key: "a".repeat(32),
    last: 0,
    mediaConsent: true,
    mediaNotice: kiosk().mediaNotice,
  };
  const { code } = kiosk("prepare", args);
  const submit = (reason) => sheet.call({ v: 2, op: "reason", code, reason });
  assert.deepEqual(sheet.call({ v: 2, op: "checkReason", code }), {
    ok: true,
    label: "이른 입장",
  });
  assert.equal(
    kiosk("sign", { ...args, png, reason: "직접" }).error,
    "qrRequired",
  );
  assert.equal(submit("   ").error, "blank");
  assert.equal(submit("a".repeat(151)).error, "blank");
  assert.deepEqual(submit("=1+2"), { ok: true });
  assert.equal(submit("바꿈").error, "qrUsed");
  assert.equal(api("kiosk")("sign", { ...args, png }).error, "qrRequired");
  assert.equal(
    kiosk("reasonStatus", { ...args, action: "exit" }).error,
    "qrExpired",
  );
  assert.equal(kiosk("reasonStatus", args).ready, true);
  const signed = kiosk("sign", { ...args, png });
  assert.equal(signed.ok, true);
  assert.equal(JSON.stringify(signed).includes("=1+2"), false);
  assert.equal(submit("바꿈").error, "qrExpired");
  assert.equal(admin().events[0].reason, "=1+2");
  assert.equal(admin("signature", args).png, png);
  assert.equal(sheet.book.formulas.length, 0);
  const leave = {
    ...args,
    key: "b".repeat(32),
    action: "leave",
    last: signed.people[0].last,
  };
  const qr = kiosk("prepare", leave);
  assert.ok(kiosk("cancelReason", leave).ok);
  assert.equal(
    sheet.call({ v: 2, op: "reason", code: qr.code, reason: "개인" }).error,
    "qrExpired",
  );
  const fresh = kiosk("prepare", { ...leave, key: "c".repeat(32) });
  vm.runInContext(
    'Date.now=()=>Date.parse("2026-12-18T11:03:01+09:00")',
    sheet.script,
  );
  assert.equal(
    sheet.call({ v: 2, op: "reason", code: fresh.code, reason: "개인" }).error,
    "qrExpired",
  );
});
test("오전 9시부터 테스트와 실사용 분리, 관리자 일괄 삭제 범위 보호", () => {
  const { sheet, api } = setup();
  const clock = (t) =>
    vm.runInContext(
      'Date.now=()=>Date.parse("2026-12-20T' + t + '+09:00")',
      sheet.script,
    );
  clock("08:59:59");
  const a = api("admin"),
    k = api("kiosk");
  a("configure", { meal: "lunch", id: "P01", value: true });
  a("configure", { meal: "lunch", value: true });
  const meal = { id: "P01", action: "lunch", key: "a".repeat(32), png };
  assert.ok(k("sign", meal).ok);
  assert.equal(k("clearTests", { keys: [meal.key] }).error, "denied");
  clock("09:00:00");
  assert.equal(k().people[0].received.lunch, 0);
  assert.equal(k().testing, false);
  assert.ok(k("sign", { ...meal, key: "b".repeat(32) }).ok);
  assert.equal(a("clearTests", { keys: [] }).error, "changed");
  const result = a("clearTests", { keys: [meal.key] });
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].test, false);
  assert.ok(result.people[0].received.lunch);
  assert.ok(result.people[0].applied.lunch);
  assert.ok(result.open.lunch);
  assert.equal(sheet.book.getSheetByName("서명 기록").images.length, 1);
});
test("촬영 동의는 현재 문구로 서명한 입장만 기록하고 취소 시 함께 삭제한다", () => {
  const { kiosk, admin, sheet, sign } = setup();
  const notice = kiosk().mediaNotice;
  assert.match(notice, /Geek Byte와 숏버스 스테이션/);
  const log = sheet.book.getSheetByName("서명 기록");
  assert.equal(sign("enter", 0, { mediaConsent: false }).error, "consent");
  assert.equal(sign("enter", 0, { mediaConsent: undefined }).error, "consent");
  assert.equal(sign("enter", 0, { mediaConsent: "true" }).error, "consent");
  assert.equal(sign("enter", 0, { mediaNotice: "이전 문구" }).error, "consent");
  assert.equal(log.getLastRow(), 1);
  const key = "1".repeat(32);
  assert.ok(sign("enter", 0, { key }).ok);
  assert.ok(sign("enter", 0, { key }).ok);
  assert.equal(log.getLastRow(), 2);
  assert.equal(log.cell(2, 26), "테스트 사유");
  assert.equal(log.cell(2, 27), "동의");
  assert.equal(log.cell(2, 28), notice);
  assert.equal(admin().events[0].mediaNotice, notice);
  assert.equal(admin("signature", { key }).png, png);
  assert.equal(kiosk().events, undefined);
  assert.ok(kiosk("undo", { key }).ok);
  assert.equal(log.getLastRow(), 1);
  assert.equal(admin().events.length, 0);
});
test("기존 입장에 동의를 소급하지 않고 재입장 시에는 다시 받는다", () => {
  const { sheet, admin, sign } = setup();
  const log = sheet.book.getSheetByName("서명 기록");
  const at = Date.parse("2026-12-18T10:00:00+09:00");
  log.getRange(2, 6, 1, 4).setValues([["P01", "old", "enter", at]]);
  assert.equal(admin().events[0].mediaNotice, undefined);
  const leave = sign("exit", at);
  assert.ok(leave.ok);
  assert.equal(
    sign("enter", leave.people[0].last, { mediaConsent: false }).error,
    "consent",
  );
  assert.ok(sign("enter", leave.people[0].last).ok);
  const history = admin().events;
  assert.equal(history[0].mediaNotice, undefined);
  assert.equal(history[1].mediaNotice, undefined);
  assert.ok(history[2].mediaNotice);
});
test("외출 중에는 두 기기 모두 퇴장 사유와 서명을 막고 복귀한 뒤에만 퇴장한다", () => {
  const { sheet, admin, kiosk, sign, api } = setup();
  const second = api("kiosk");
  const entered = sign("enter").people[0];
  const away = sign("leave", entered.last).people[0];
  const exit = {
    action: "exit",
    id: away.id,
    last: away.last,
    key: randomBytes(16).toString("hex"),
  };
  for (const client of [kiosk, second]) {
    assert.deepEqual(client("prepare", exit), {
      ok: false,
      error: "returnFirst",
    });
    assert.equal(client("sign", { ...exit, png }).error, "returnFirst");
    assert.equal(client().people[0].status, "외출 중");
  }
  assert.equal(admin().events.length, 2);
  assert.equal(sheet.book.getSheetByName("서명 기록").images.length, 2);
  const returned = sign("back", away.last).people[0];
  assert.equal(returned.status, "입장 중");
  assert.ok(sign("exit", returned.last).ok);
  assert.equal(second().people[0].status, "퇴장");
  const history = admin().events;
  assert.deepEqual(
    history.map((e) => e.action),
    ["enter", "leave", "back", "exit"],
  );
  assert.equal(admin("delete", history[2]).error, "dependent");
  assert.equal(kiosk("undo", { key: history[2].key }).error, "dependent");
});
test("이전 버전에서 외출 직후 퇴장한 이력이 있어도 이후 재입장 취소가 가능하다", () => {
  const { sheet, sign, kiosk } = setup();
  const log = sheet.book.getSheetByName("서명 기록");
  const start = Date.parse("2026-12-18T10:00:00+09:00");
  log
    .getRange(2, 6, 3, 4)
    .setValues(
      ["enter", "leave", "exit"].map((action, i) => [
        "P01",
        "old" + i,
        action,
        start + i,
      ]),
    );
  const key = randomBytes(16).toString("hex");
  assert.ok(sign("enter", start + 2, { key }).ok);
  assert.equal(kiosk("undo", { key }).people[0].status, "퇴장");
});
test("입장, 외출, 복귀, 퇴장, 재입장과 서명 보존", () => {
  const { admin, sign, sheet } = setup();
  assert.equal(sign("enter", 0, { png: "" }).error, "signature");
  assert.equal(sign("back").error, "stale");
  let last = 0;
  for (const action of [
    "enter",
    "leave",
    "back",
    "leave",
    "back",
    "exit",
    "enter",
  ]) {
    const answer = sign(action, last);
    assert.ok(answer.ok);
    last = answer.people[0].last;
  }
  assert.equal(sign("leave", 0).error, "stale");
  const history = admin().events;
  assert.equal(history.length, 7);
  assert.equal(admin("signature", { key: history[0].key }).png, png);
  assert.equal(sheet.book.getSheetByName("출석부").cell(2, 7), "입장 중");
  assert.equal(sheet.book.formulas.length, 0);
});
test("두 키오스크에 점심과 저녁 3단계 변경을 즉시 반영하고 종료 시 서명을 거부", () => {
  const { admin, kiosk, api, sign, sheet } = setup();
  const second = api("kiosk");
  assert.deepEqual(kiosk().phases, { lunch: "before", dinner: "before" });
  assert.equal(
    second("configure", { meal: "lunch", phase: "serving" }).error,
    "denied",
  );
  assert.equal(
    admin("configure", { meal: "dinner", phase: "invalid" }).error,
    "invalid",
  );
  assert.ok(admin("configure", { meal: "lunch", id: "P01", value: true }).ok);
  assert.ok(admin("configure", { meal: "dinner", phase: "serving" }).ok);
  for (const phase of ["serving", "ended", "before", "serving"]) {
    const result = admin("configure", { meal: "lunch", phase });
    assert.ok(result.ok);
    const n = sheet.stats.opens;
    for (const client of [kiosk, second]) {
      const state = client();
      assert.deepEqual(state.phases, { lunch: phase, dinner: "serving" });
      assert.equal(state.open.lunch, phase === "serving");
      assert.ok(state.people[0].applied.lunch);
      assert.equal(state.events, undefined);
    }
    assert.equal(sheet.stats.opens, n);
    sheet.cache.clear();
    assert.equal(second().phases.lunch, phase);
    if (phase !== "serving") assert.equal(sign("lunch").error, "closed");
  }
  assert.ok(sign("lunch").ok);
  assert.ok(admin("configure", { meal: "lunch", phase: "ended" }).ok);
  assert.equal(sign("lunch").error, "received");
  assert.ok(second().people[0].received.lunch);
  assert.equal(second().events, undefined);
});
test("외출 중에는 두 기기에서 점심·저녁을 받을 수 없고 복귀 서명 후 수령한다", () => {
  const { sheet, kiosk, admin, sign, api } = setup();
  const second = api("kiosk");
  const meals = ["lunch", "dinner"];
  for (const meal of meals) {
    assert.ok(admin("configure", { meal, id: "P01", value: true }).ok);
    assert.ok(admin("configure", { meal, phase: "serving" }).ok);
  }
  const entered = sign("enter").people[0];
  vm.runInContext(
    'Date.now=()=>Date.parse("2026-12-18T11:30:00+09:00")',
    sheet.script,
  );
  const away = sign("leave", entered.last).people[0];
  for (const action of meals) {
    // 다른 기기가 외출 전부터 열어 둔 서명 화면에서 제출해도 차단한다.
    for (const [client, last] of [
      [kiosk, away.last],
      [second, entered.last],
    ]) {
      const result = client("sign", {
        id: away.id,
        action,
        last,
        png,
        key: randomBytes(16).toString("hex"),
      });
      assert.equal(result.error, "returnFirst");
      assert.equal(result.people[0].status, "외출 중");
      assert.equal(result.people[0].received[action], 0);
    }
  }
  assert.equal(admin().events.length, 2);
  assert.equal(sheet.book.getSheetByName("서명 기록").images.length, 2);
  const returned = sign("back", away.last).people[0];
  for (const meal of meals) {
    assert.ok(sign(meal, returned.last).ok);
    assert.ok(second().people[0].received[meal]);
  }
  const back = admin().events[2];
  assert.equal(admin("delete", back).error, "dependent");
  assert.equal(kiosk("undo", { key: back.key }).error, "dependent");
  assert.ok(sign("leave", returned.last).ok);
  for (const meal of meals) assert.equal(sign(meal).error, "received");
});

test("식사별 신청과 배식, 두 기기의 중복 수령 차단 및 재전송", () => {
  const { sheet, kiosk, admin, sign, api } = setup();
  const kiosk2 = api("kiosk");
  for (const meal of ["lunch", "dinner"]) {
    const set = (value, id) => admin("configure", { meal, value, id });
    assert.equal(sign(meal).error, "unregistered");
    assert.ok(set(true, "P01").ok);
    assert.equal(sign(meal).error, "closed");
    assert.ok(set(true).ok);
    assert.ok(kiosk().open[meal]);
    const key = randomBytes(16).toString("hex");
    sheet.lock.held = true;
    assert.equal(sign(meal).error, "busy");
    sheet.lock.held = false;
    assert.ok(sign(meal, 0, { key }).ok);
    assert.ok(sign(meal, 0, { key }).ok);
    assert.equal(
      kiosk2("sign", {
        action: meal,
        id: "P01",
        png,
        key: randomBytes(16).toString("hex"),
      }).error,
      "received",
    );
    assert.ok(set(false).ok);
    assert.ok(set(true).ok);
    assert.equal(set(false, "P01").error, "received");
    assert.equal(sign(meal).error, "received");
  }
  assert.equal(admin().events.length, 2);
});
test("시트 이미지, 관리자 삭제, 앞선 출입 상태 복원과 재전송 방지", () => {
  const { sheet, sign, admin, kiosk, api } = setup();
  const log = sheet.book.getSheetByName("서명 기록");
  const first = sign("enter");
  const later = sign("leave", first.people[0].last);
  assert.ok(later.ok);
  const [enter, leave] = admin().events;
  assert.equal(log.images.length, 2);
  assert.equal(log.images[0].blob.type, "image/png");
  assert.equal(log.images[0].getAltTextTitle(), "GB:" + enter.key);
  assert.equal(kiosk("delete", leave).error, "denied");
  assert.equal(api("kiosk")("undo", { key: leave.key }).error, "undoExpired");
  assert.equal(admin("delete", enter).error, "dependent");
  assert.equal(admin("delete", { ...leave, id: "P02" }).error, "stale");
  assert.equal(kiosk("undo", { key: leave.key }).people[0].status, "입장 중");
  assert.equal(
    sign("leave", first.people[0].last, { key: leave.key }).error,
    "missing",
  );
  assert.equal(admin("signature", leave).error, "missing");
  assert.equal(admin("signature", enter).png, png);
  log.images = [];
  sheet.script.refreshPreviews();
  sheet.script.refreshPreviews();
  assert.equal(log.images.length, 1);
  assert.equal(admin("delete", enter).people[0].status, "미입장");
  assert.equal(kiosk().people[0].status, "미입장");
  assert.equal(log.getLastRow(), 1);
  assert.equal(log.images.length, 0);
  assert.equal(admin("delete", enter).error, "missing");
});
test("식사 취소 후 재수령, 다른 서명은 그대로 유지", () => {
  const { sheet, sign, admin, kiosk } = setup();
  for (const meal of ["lunch", "dinner"]) {
    admin("configure", { meal, value: true, id: "P01" });
    admin("configure", { meal, value: true });
    assert.ok(sign(meal).ok);
  }
  const [lunch, dinner] = admin().events;
  sheet.cache.clear();
  assert.equal(kiosk("undo", { key: lunch.key }).error, "undoExpired");
  const person = admin("delete", lunch).people[0];
  assert.equal(person.received.lunch, 0);
  assert.ok(person.applied.lunch);
  assert.ok(person.received.dinner);
  assert.ok(sign("lunch").ok);
  assert.equal(admin("signature", dinner).png, png);
  assert.equal(sheet.book.getSheetByName("서명 기록").images[0].row, 2);
});
