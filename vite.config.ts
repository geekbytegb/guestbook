import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 이 앱이 열리는 가장 오래된 브라우저. (이 버전의 엔진에서 주요 흐름을 실제로 돌려 확인했다.)
 * - iPad: iPadOS 14.5 (Safari 14.1) — 2014년에 나온 iPad Air 2 부터
 * - 안드로이드 태블릿: Chrome 85 (삼성 인터넷 14) — 안드로이드 5 에서도 설치되는 버전
 * - Firefox 78
 * 앱 코드를 읽지 못할 만큼 오래된 브라우저에서는 public/compat.js 가 안내 화면을 보여 준다.
 */
const SUPPORTED_BROWSERS = [
  "es2020",
  "chrome85",
  "edge85",
  "firefox78",
  "safari14.1",
  "ios14.5",
];

/**
 * 시트 연결 주소(VITE_SHEET_ENDPOINT)로 요청할 때 브라우저가 접속하게 되는 곳.
 * 주소 모양이 맞지 않으면 연결이 조용히 꺼진 채 배포되지 않도록 빌드를 멈춘다. (src/sync/config.ts 와 같은 모양만 받는다.)
 */
function sheetOrigins(endpoint: string): string[] {
  if (!endpoint) return [];
  if (
    /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint)
  ) {
    // Apps Script 는 요청을 받은 뒤 대답이 놓인 googleusercontent 주소로 넘겨 준다.
    return [
      "https://script.google.com",
      "https://script.googleusercontent.com",
    ];
  }
  // 개발용 로컬 서버 (npm run dev:sheet)
  const local = /^(http:\/\/(?:localhost|127\.0\.0\.1):\d+)\/[\w/-]*$/.exec(
    endpoint,
  );
  if (local) return [local[1]];
  throw new Error(
    "VITE_SHEET_ENDPOINT 는 Apps Script 웹 앱 주소(https://script.google.com/macros/s/…/exec)여야 합니다.",
  );
}

/**
 * 앱이 접속할 수 있는 곳을 브라우저에 알린다.
 * 시트 연결을 켠 빌드에서만 그 주소를 허용하고, 아니면 이 사이트 밖으로는 아무 데도 접속하지 못한다.
 */
function buildCsp(env: Record<string, string>): string {
  const connect = [
    "'self'",
    ...sheetOrigins((env.VITE_SHEET_ENDPOINT ?? "").trim()),
  ];
  return [
    // 아래에 따로 적지 않은 종류의 자원은 이 사이트에서만 불러온다.
    // ('none' 으로 두면 worker-src · manifest-src 를 모르는 오래된 브라우저에서 오프라인 캐시와 앱 설치가 막힌다.)
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "script-src 'self'",
    // 눈·손글씨 도구의 위치와 크기를 style 속성으로 정하므로 인라인 스타일은 허용한다. (스크립트는 허용하지 않는다.)
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'none'",
    "media-src 'none'",
    "manifest-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self'",
    "form-action 'none'",
  ].join("; ");
}

/** 배포 빌드에만 CSP를 넣는다. (개발 서버는 HMR용 인라인 스크립트가 필요하다.) */
function contentSecurityPolicy(csp: string): Plugin {
  return {
    name: "guestbook-csp",
    apply: "build",
    transformIndexHtml() {
      return [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: csp },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

async function listFiles(dir: string, root = dir): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const full = join(dir, entry.name);
      return entry.isDirectory()
        ? listFiles(full, root)
        : [relative(root, full).replaceAll("\\", "/")];
    }),
  );
  return files.flat();
}

/**
 * 빌드 결과물 목록을 public/sw.js 의 자리표시자에 채워 넣어
 * 태블릿이 오프라인이어도 앱 전체가 열리도록 미리 캐시한다.
 */
function precacheServiceWorker(): Plugin {
  let outDir = "dist";
  return {
    name: "guestbook-precache-sw",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const swPath = join(outDir, "sw.js");
      const files = (await listFiles(outDir))
        .filter((file) => file !== "sw.js")
        .sort();

      const source = await readFile(swPath, "utf8");

      // 앱 파일이나 서비스 워커 자체가 바뀌면 캐시 이름도 바뀐다.
      const hash = createHash("sha256");
      hash.update(source);
      for (const file of files) {
        hash.update(file);
        hash.update(await readFile(join(outDir, file)));
      }
      const version = hash.digest("hex").slice(0, 12);

      const versionMarker = 'const VERSION = "dev";';
      const assetsMarker = "const ASSETS = [];";
      if (!source.includes(versionMarker) || !source.includes(assetsMarker)) {
        throw new Error("public/sw.js 에서 자리표시자를 찾지 못했습니다.");
      }
      const assets = files.map((file) => `./${file}`);
      await writeFile(
        swPath,
        source
          .replace(versionMarker, `const VERSION = ${JSON.stringify(version)};`)
          .replace(assetsMarker, `const ASSETS = ${JSON.stringify(assets)};`),
      );
    },
  };
}

/**
 * 관리자 화면에 보여 줄 앱 버전: "커밋한 시각(한국 시각) · 커밋".
 * 빌드한 시각이 아니라 커밋한 시각을 쓴다. 같은 커밋을 다시 배포해도 파일이 달라지지 않아야
 * 태블릿이 "새 버전"으로 여겨 새로고침하지 않는다.
 */
function appVersion(): string {
  try {
    const git = (args: string) =>
      execSync(`git ${args}`, { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim();
    const committedAt = new Date(
      Number(git("show -s --format=%ct HEAD")) * 1000,
    );
    const when = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Seoul",
      dateStyle: "short",
      timeStyle: "short",
    }).format(committedAt);
    return `${when} · ${git("rev-parse --short=7 HEAD")}`;
  } catch {
    // git 없이 빌드한 경우 (소스만 내려받았을 때 등)
    return "버전 정보 없음";
  }
}

/**
 * 배포 주소를 알 때만, 메신저에 주소를 붙여 넣으면 보이는 미리보기 정보를 넣는다.
 * (미리보기 그림은 주소 전체를 적어야 해서, 주소를 모르는 빌드에는 넣을 수 없다.)
 */
function linkPreview(siteUrl: string | undefined): Plugin {
  const base = siteUrl && /^https:\/\/[^\s"<>]+$/.test(siteUrl) ? siteUrl : "";
  const root = base.endsWith("/") ? base : `${base}/`;
  const properties: Record<string, string> = {
    "og:type": "website",
    "og:site_name": "Geek Byte",
    "og:title": "Geek Byte 출석부",
    "og:description": "겨울 워크숍 출입과 식사 수령을 위한 전자 출석부",
    "og:url": root,
    "og:image": `${root}icon-512.png`,
  };
  return {
    name: "guestbook-link-preview",
    apply: "build",
    transformIndexHtml() {
      if (!base) return [];
      return Object.entries(properties).map(([property, content]) => ({
        tag: "meta",
        attrs: { property, content },
        injectTo: "head" as const,
      }));
    },
  };
}

export default defineConfig(({ mode }) => {
  // .env.local 또는 배포 환경 변수의 VITE_ 값. (없으면 태블릿 연결 기능 없이 빌드된다.)
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    // 상대 경로로 빌드해 https://<org>.github.io/<repo>/ 어디에 올려도 동작한다.
    base: "./",
    define: { __APP_VERSION__: JSON.stringify(appVersion()) },
    build: {
      // 오래된 태블릿에서도 열리도록 문법과 CSS 를 이 브라우저들에 맞춰 내보낸다.
      // (지원 범위를 바꾸면 public/compat.js 와 README 의 "지원하는 태블릿"도 함께 고친다.)
      target: SUPPORTED_BROWSERS,
      cssTarget: SUPPORTED_BROWSERS,
    },
    plugins: [
      react(),
      contentSecurityPolicy(buildCsp(env)),
      linkPreview(process.env.SITE_URL),
      precacheServiceWorker(),
    ],
  };
});
