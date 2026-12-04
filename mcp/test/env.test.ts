import { test } from "node:test";
import assert from "node:assert/strict";
import { opencodeEnv } from "../src/env.ts";

const none = { passEnv: [] as string[] };

test("opencodeEnv keeps the basics, network, opencode config and provider credentials", () => {
  const parent = {
    PATH: "/bin", HOME: "/home/u", USER: "u", LOGNAME: "u", SHELL: "/bin/sh", TMPDIR: "/tmp", TZ: "UTC",
    TERM: "xterm", COLORTERM: "truecolor", LANG: "C.UTF-8", LANGUAGE: "en", LC_ALL: "C.UTF-8", LC_CTYPE: "C",
    HTTP_PROXY: "http://p", https_proxy: "http://p", NO_PROXY: "localhost", all_proxy: "socks5://p",
    NODE_EXTRA_CA_CERTS: "/ca.pem", SSL_CERT_FILE: "/ca", SSL_CERT_DIR: "/cas", REQUESTS_CA_BUNDLE: "/r", CURL_CA_BUNDLE: "/c",
    NODE_USE_ENV_PROXY: "1",
    OPENCODE_CONFIG_CONTENT: "{}", OPENCODE_API_KEY: "k", XDG_CONFIG_HOME: "/home/u/.config",
    ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o", OPENROUTER_API_KEY: "r", GEMINI_API_KEY: "g",
    GOOGLE_GENERATIVE_AI_API_KEY: "g2", GROQ_API_KEY: "q", MISTRAL_API_KEY: "m", DEEPSEEK_API_KEY: "d", XAI_API_KEY: "x",
    CLOUDFLARE_API_TOKEN: "cf", OPENAI_BASE_URL: "https://o",
    AWS_ACCESS_KEY_ID: "i", AWS_SECRET_ACCESS_KEY: "s", AWS_SESSION_TOKEN: "t", AWS_REGION: "eu", AWS_DEFAULT_REGION: "eu",
    AWS_PROFILE: "p", AWS_BEARER_TOKEN_BEDROCK: "b", AZURE_RESOURCE_NAME: "az", AZURE_API_KEY: "azk",
    AZURE_COGNITIVE_SERVICES_RESOURCE_NAME: "azc",
    GOOGLE_APPLICATION_CREDENTIALS: "/gc.json", GOOGLE_CLOUD_PROJECT: "gp", GOOGLE_CLOUD_LOCATION: "us", VERTEX_LOCATION: "us",
    GOOGLE_VERTEX_PROJECT: "vp", GOOGLE_VERTEX_LOCATION: "vl", HF_TOKEN: "hf", COPILOT_GITHUB_TOKEN: "cp",
  };
  assert.deepEqual(opencodeEnv(parent, none), parent);
});

test("opencodeEnv drops host tokens, unknown variables and subharness's own settings", () => {
  const out = opencodeEnv({
    PATH: "/bin",
    CLAUDE_CODE_MESSAGING_TOKEN: "x", CLAUDE_SESSION_INGRESS_TOKEN_FILE: "/f", CLAUDE_CODE_USER_EMAIL: "e",
    CLAUDE_CODE_ACCOUNT_UUID: "u", CLAUDECODE: "1", CLAUDE_API_KEY: "c", CCR_TOKEN: "c", CCR_SOME_API_KEY: "c",
    MCP_PROXY_API_KEY: "m", SUBHARNESS_SERVER: "private", SUBHARNESS_X_API_KEY: "s",
    AZURE_CLIENT_SECRET: "a", AZURE_DEVOPS_EXT_PAT: "a", SSH_AUTH_SOCK: "/s",
    FOO_TOKEN: "f", GITHUB_TOKEN: "gh", SECRET: "s", NODE_OPTIONS: "--require x", GIT_DIR: "/g", XDG_DATA_HOME: "/d",
    claude_code_lower_token: "l", Ccr_mixed_api_key: "l", undefinedOne: undefined,
  }, none);
  assert.deepEqual(out, { PATH: "/bin" });
});

test("opencodeEnv: SUBHARNESS_PASS_ENV adds exact names (even excluded ones) and prefix globs (never excluded ones)", () => {
  const parent = { PATH: "/bin", FOO_TOKEN: "f", MY_A: "a", MY_B: "b", OTHER: "o", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_X: "x", GITHUB_TOKEN: "g" };
  assert.deepEqual(opencodeEnv(parent, { passEnv: ["FOO_TOKEN", "MY_*", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE*"] }), {
    PATH: "/bin", FOO_TOKEN: "f", MY_A: "a", MY_B: "b", CLAUDE_CODE_USE_BEDROCK: "1",
  });
});

test("opencodeEnv matches Windows names in any case", () => {
  const parent = {
    Path: "C:\\bin", SystemRoot: "C:\\Windows", SYSTEMROOT: "C:\\Windows", ComSpec: "cmd.exe", PATHEXT: ".EXE", windir: "C:\\Windows",
    USERPROFILE: "C:\\Users\\u", APPDATA: "a", LocalAppData: "l", ProgramData: "pd", ProgramFiles: "pf", TEMP: "t", Tmp: "t",
    SystemDrive: "C:", USERNAME: "u", HOMEDRIVE: "C:", HOMEPATH: "\\Users\\u", COMPUTERNAME: "pc",
    PROCESSOR_ARCHITECTURE: "AMD64", NUMBER_OF_PROCESSORS: "8", "ProgramFiles(x86)": "pf86", CommonProgramFiles: "cpf",
    "CommonProgramFiles(x86)": "cpf86", ProgramW6432: "pw",
    Http_Proxy: "http://p", OneDrive: "o", SESSIONNAME: "Console",
  };
  const out = opencodeEnv(parent, none);
  const { OneDrive, SESSIONNAME, ...kept } = parent;
  assert.deepEqual(out, kept);
});
