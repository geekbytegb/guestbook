import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs["recommended-latest"],
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["public/sw.js"],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    // 아주 오래된 브라우저에서도 실행되어야 하는 파일: 옛 문법(ES5)만 허용한다.
    files: ["public/compat.js"],
    languageOptions: {
      ecmaVersion: 5,
      sourceType: "script",
      globals: globals.browser,
    },
  },
  {
    // 구글 시트에 붙여 넣는 스크립트. 모듈이 아니고, 구글이 제공하는 서비스를 전역으로 쓴다.
    // 맨 위의 함수들(doPost, onOpen, 메뉴 항목)은 구글이 이름으로 찾아 부른다.
    files: ["apps-script/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        CacheService: "readonly",
        ContentService: "readonly",
        HtmlService: "readonly",
        LockService: "readonly",
        PropertiesService: "readonly",
        SpreadsheetApp: "readonly",
        Utilities: "readonly",
        console: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { vars: "local", caughtErrors: "none" },
      ],
    },
  },
  {
    files: ["tests/**/*.mjs", "vite.config.ts"],
    languageOptions: { globals: globals.node },
  },
);
