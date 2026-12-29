import { text } from "./i18n";
import type * as Http from "node:http";
import type * as Https from "node:https";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import type { Credentials } from "./credentials";
import { UserError } from "./config";

export interface ApiResponse {
  data: unknown;
}
export type Transport = (path: string) => Promise<ApiResponse>;

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

function connectionError(): UserError {
  return new UserError(text("Could not connect to Vikunja. Check your connection, the server URL, and its certificate.", "Нет связи с Vikunja. Проверь подключение, URL и сертификат сервера."));
}

function statusError(status: number): UserError {
  return new UserError(status === 401 ? text("Vikunja rejected the token (401).", "Vikunja отклонила токен (401).") :
    status === 403 ? text("The token does not have permission to read Vikunja data (403).", "Нет прав на чтение данных Vikunja (403).") :
    status >= 300 && status < 400 ? text("Vikunja returned a redirect. Enter the final server URL in the settings.", "Vikunja вернула перенаправление. Укажите конечный URL сервера в настройках.") :
    status === 429 ? text("Vikunja rate limit reached (429). Increase the refresh interval.", "Vikunja ограничила частоту запросов (429). Увеличь интервал обновления.") :
    text(`Vikunja error (HTTP ${status}).`, `Ошибка Vikunja (HTTP ${status}).`));
}

function parseJson(body: string): ApiResponse {
  try {
    return { data: JSON.parse(body) };
  } catch {
    throw new UserError(text("Vikunja returned invalid JSON.", "Vikunja вернула некорректный JSON."));
  }
}

// Count UTF-8 bytes without allocating another copy of the native response.
function exceedsResponseLimit(text: string): boolean {
  if (text.length > MAX_RESPONSE_BYTES) return true;
  if (text.length <= MAX_RESPONSE_BYTES / 3) return false;
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff &&
      text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > MAX_RESPONSE_BYTES) return true;
  }
  return false;
}

export function createMobileTransport(
  credentials: Credentials,
  request: (params: RequestUrlParam) => Promise<Pick<RequestUrlResponse, "status" | "text">>,
  timeoutMs = 15000,
): Transport {
  return async (path) => {
    if (!path.startsWith("/api/v2/") || path.includes("..")) {
      throw new UserError(text("Invalid API path.", "Некорректный путь API."));
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      // requestUrl cannot cancel a native request or control redirects. This only
      // bounds waiting; Obsidian may keep downloading/follow redirects underneath.
      const response = await Promise.race([
        Promise.resolve().then(() => request({
          url: credentials.baseUrl + path,
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: "Bearer " + credentials.token,
          },
          throw: false,
        })).catch(() => { throw connectionError(); }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(connectionError()), timeoutMs);
        }),
      ]);
      if (response.status !== 200) throw statusError(response.status);
      // The native API has already buffered the body; this cannot bound download
      // memory, only prevent oversized responses from reaching JSON parsing.
      if (exceedsResponseLimit(response.text)) {
        throw new UserError(text("The Vikunja response is too large.", "Ответ Vikunja слишком большой."));
      }
      return parseJson(response.text);
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createTransport(credentials: Credentials, timeoutMs = 15000): Transport {
  // Node networking is desktop-only; loading the plugin on Android must not require it.
  const http: typeof Http = require("node:http");
  const https: typeof Https = require("node:https");
  return (path) => new Promise((resolve, reject) => {
    if (!path.startsWith("/api/v2/") || path.includes("..")) {
      reject(new UserError(text("Invalid API path.", "Некорректный путь API.")));
      return;
    }
    const url = new URL(credentials.baseUrl + path);
    const protocol = url.protocol === "https:" ? https : http;
    const request = protocol.request(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + credentials.token,
        "User-Agent": "Vikunja-Connect/0.1.1",
      },
    });
    const timer = setTimeout(() => request.destroy(new Error("timeout")), timeoutMs);
    request.on("error", () => {
      clearTimeout(timer);
      reject(connectionError());
    });
    request.on("response", (response) => {
      const status = response.statusCode ?? 0;
      if (status !== 200) {
        clearTimeout(timer);
        response.destroy();
        reject(statusError(status));
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_RESPONSE_BYTES) {
          response.destroy();
          clearTimeout(timer);
          reject(new UserError(text("The Vikunja response is too large.", "Ответ Vikunja слишком большой.")));
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", () => {
        clearTimeout(timer);
        reject(new UserError(text("Could not download the complete Vikunja response.", "Не удалось полностью загрузить ответ Vikunja.")));
      });
      response.on("end", () => {
        clearTimeout(timer);
        try {
          resolve(parseJson(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error instanceof UserError ? error : new UserError(text("Vikunja returned invalid JSON.", "Vikunja вернула некорректный JSON.")));
        }
      });
    });
    request.end();
  });
}
