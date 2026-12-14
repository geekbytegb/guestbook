import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanCode,
  CODE_LENGTH,
  codeLines,
  codeSecret,
  crc24,
  encodeBase32,
  formatCode,
  generateCode,
  inspectCode,
  maskCode,
  normalizeCode,
  SECRET_BYTES,
} from "../src/sync/code.ts";

/** 비밀이 0, 1, 2, … 31 인 연결 키. */
const SECRET = Uint8Array.from({ length: SECRET_BYTES }, (_, index) => index);
const CODE = "000G40R40M30E209185GR38E1W8124GK2GAHC5RR34D1P70X3RFT5WF7";
const FORMATTED =
  "000G-40R4-0M30-E209-185G-R38E-1W81-24GK-2GAH-C5RR-34D1-P70X-3RFT-5WF7";

/** 한 글자를 다른 글자로 바꾼다. */
function withTypo(code, index) {
  const wrong = code[index] === "A" ? "B" : "A";
  return code.slice(0, index) + wrong + code.slice(index + 1);
}

test("encodeBase32 는 헷갈리는 글자를 뺀 32글자로 5비트씩 적는다", () => {
  assert.equal(encodeBase32(new Uint8Array(5)), "00000000");
  assert.equal(encodeBase32(Uint8Array.of(255)), "ZW");
  // 널리 쓰이는 Crockford Base32 와 같은 결과여야 한다.
  assert.equal(encodeBase32(new TextEncoder().encode("Hello")), "91JPRV3F");
});

test("crc24 는 표준(OpenPGP) 확인값과 같다", () => {
  assert.equal(crc24(new TextEncoder().encode("123456789")), 0x21cf02);
});

test("generateCode 는 256비트 비밀을 담은 56글자 키를 만든다", () => {
  assert.equal(CODE_LENGTH, 56);
  assert.equal(
    generateCode(() => SECRET),
    CODE,
  );
  assert.deepEqual([...codeSecret(CODE)], [...SECRET]);

  const seen = new Set();
  for (let round = 0; round < 50; round += 1) {
    const code = generateCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{56}$/);
    assert.equal(normalizeCode(code), code);
    assert.equal(codeSecret(code).length, 32);
    seen.add(code);
  }
  assert.equal(seen.size, 50);
});

test("generateCode 는 기본으로 암호용 난수 32바이트를 쓴다", (t) => {
  const asked = [];
  t.mock.method(globalThis.crypto, "getRandomValues", (array) => {
    asked.push(array.length);
    return array.fill(7);
  });
  const code = generateCode();
  assert.deepEqual(asked, [32]);
  assert.deepEqual([...codeSecret(code)], Array(32).fill(7));
});

test("normalizeCode 는 띄어쓰기·줄표·줄바꿈·소문자와 잘못 읽은 글자를 바로잡는다", () => {
  assert.equal(normalizeCode(FORMATTED), CODE);
  assert.equal(normalizeCode(FORMATTED.toLowerCase()), CODE);
  assert.equal(normalizeCode(`  ${codeLines(FORMATTED).join("\n")}\t`), CODE);
  // O 는 0 으로, I·L 은 1 로 읽는다.
  assert.equal(cleanCode("oOiIlL-0 1"), "00111101");
  assert.equal(normalizeCode(CODE.replaceAll("0", "O")), CODE);
  assert.equal(normalizeCode(CODE.replaceAll("1", "l")), CODE);
});

test("inspectCode 는 글자 수가 다르면 몇 글자인지 알려 준다", () => {
  assert.deepEqual(inspectCode("000G-40R4"), {
    code: null,
    problem: "length",
    length: 8,
  });
  assert.deepEqual(inspectCode(`${CODE}Z`), {
    code: null,
    problem: "length",
    length: 57,
  });
  for (const input of ["", null, undefined, 12345, {}]) {
    assert.deepEqual(inspectCode(input), {
      code: null,
      problem: "length",
      length: 0,
    });
    assert.equal(normalizeCode(input), null);
  }
});

test("inspectCode 는 한 글자만 틀려도, 두 글자가 바뀌어도 알아챈다", () => {
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    assert.deepEqual(
      inspectCode(withTypo(CODE, index)),
      { code: null, problem: "typo", length: 56 },
      `${index}번째 글자`,
    );
  }
  for (let index = 0; index < CODE_LENGTH - 1; index += 1) {
    if (CODE[index] === CODE[index + 1]) continue;
    const swapped =
      CODE.slice(0, index) +
      CODE[index + 1] +
      CODE[index] +
      CODE.slice(index + 2);
    assert.equal(normalizeCode(swapped), null, `${index}번째 글자 자리 바뀜`);
  }
  // 쓰지 않는 글자
  assert.equal(inspectCode(`${CODE.slice(0, 55)}U`).problem, "typo");
  assert.equal(inspectCode(`${CODE.slice(0, 55)}!`).problem, "typo");
});

test("예전 20글자 코드는 더 받지 않는다", () => {
  assert.equal(normalizeCode("ABCDEFGHJKMNPQRSTVWX"), null);
});

test("codeSecret 은 올바른 키가 아니면 던진다", () => {
  assert.throws(() => codeSecret(withTypo(CODE, 3)));
  assert.throws(() => codeSecret(FORMATTED)); // 정리하지 않은 모양
  assert.throws(() => codeSecret(""));
});

test("formatCode · maskCode · codeLines", () => {
  assert.equal(formatCode(CODE), FORMATTED);
  assert.deepEqual(codeLines(FORMATTED), [
    "000G-40R4-0M30-E209-185G-R38E-1W81",
    "24GK-2GAH-C5RR-34D1-P70X-3RFT-5WF7",
  ]);
  const masked = maskCode(CODE);
  assert.equal(masked, `000G${"-••••".repeat(13)}`);
  // 가린 모양에는 앞 네 글자 말고는 키의 글자가 남지 않는다.
  assert.equal(masked.replace(/[•-]/g, ""), "000G");
  assert.deepEqual(
    codeLines(masked).map((line) => line.length),
    [34, 34],
  );
});
