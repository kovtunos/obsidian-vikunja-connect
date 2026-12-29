import { text } from "./i18n";
import type * as Fs from "node:fs/promises";
import type * as Os from "node:os";
import type * as Path from "node:path";
import { Settings, UserError } from "./config";

export interface Credentials {
  baseUrl: string;
  token: string;
}
export function validateCredentials(url: string, token: string): Credentials {
  let parsed: URL;
  try { parsed = new URL(url.trim()); }
  catch { throw new UserError(text("Enter a valid Vikunja server URL.", "Укажите корректный URL сервера Vikunja.")); }
  if (!["http:", "https:"].includes(parsed.protocol) ||
      parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new UserError(text("Use an HTTP(S) URL without a username, password, query string, or fragment.", "URL должен быть HTTP(S)-адресом без логина, пароля, query и fragment."));
  }
  const secret = token.trim();
  if (!secret || /\s/.test(secret)) {
    throw new UserError(text("Enter a Vikunja API token without spaces or line breaks.", "Укажите API-токен Vikunja без пробелов и переносов строк."));
  }
  return { baseUrl: parsed.toString().replace(/\/+$/, ""), token: secret };
}

export function parseCredentialFile(contents: string): Credentials {
  const values: Record<string, string> = {};
  for (const raw of contents.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) throw new UserError(text("Invalid connection file format. Use KEY=value lines.", "Некорректный формат файла подключения. Ожидаются строки KEY=value."));
    const key = match[1]!;
    if (!["VIKUNJA_URL", "VIKUNJA_TOKEN"].includes(key)) continue;
    if (key in values) throw new UserError(text("Connection variables must not be repeated.", "Переменные подключения не должны повторяться."));
    let value = match[2]!.trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      if (value.length < 2 || value.at(-1) !== value[0]) {
        throw new UserError(text("Unclosed quotation marks in the connection file.", "Незакрытые кавычки в файле подключения."));
      }
      value = value.slice(1, -1);
    }
    // No interpolation, shell evaluation or command execution.
    values[key] = value;
  }
  return validateCredentials(values.VIKUNJA_URL ?? "", values.VIKUNJA_TOKEN ?? "");
}

export async function readCredentials(settings: Settings, mobile = false): Promise<Credentials> {
  if (settings.credentialMode === "manual") {
    return validateCredentials(settings.serverUrl, settings.apiToken);
  }
  if (mobile) {
    throw new UserError(text("External connection files are unavailable on Android. Enter the URL and API token in the Vikunja Connect settings.", "На Android внешний файл подключения недоступен. Укажи URL и API-токен в настройках Vikunja Connect."));
  }
  // Node modules exist only on desktop; mobile must never load them.
  const { open, stat }: typeof Fs = require("node:fs/promises");
  const { homedir }: typeof Os = require("node:os");
  const { isAbsolute, join }: typeof Path = require("node:path");
  const input = settings.credentialPath.trim();
  const path = input.startsWith("~/") ? join(homedir(), input.slice(2)) : input;
  if (!path || !isAbsolute(path)) {
    throw new UserError(text("Enter an absolute path to the connection file or a path starting with ~/.", "Укажите абсолютный путь к файлу подключения или путь с ~/."));
  }
  let file: Awaited<ReturnType<typeof open>>;
  try {
    if (!(await stat(path)).isFile()) throw new UserError(text("The connection path must point to a regular file.", "Путь подключения должен указывать на обычный файл."));
    file = await open(path, "r");
  }
  catch { throw new UserError(text("Could not open the connection file. Check the path and file permissions.", "Не удалось открыть файл подключения. Проверь путь и права доступа.")); }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 65536) {
      throw new UserError(text("The connection file must be a plain text file no larger than 64 KiB.", "Файл подключения должен быть обычным текстовым файлом не больше 64 КБ."));
    }
    const buffer = Buffer.alloc(65537);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 65536) throw new UserError(text("The connection file is too large.", "Файл подключения слишком большой."));
    return parseCredentialFile(buffer.subarray(0, bytesRead).toString("utf8"));
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(text("Could not read the connection file.", "Не удалось прочитать файл подключения."));
  } finally { await file.close(); }
}
