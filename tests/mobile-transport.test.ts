import test from "node:test";
import assert from "node:assert/strict";
import { createMobileTransport } from "../src/transport";
import { VikunjaApi } from "../src/api";
import { UserError } from "../src/config";
import { setLanguage } from "../src/i18n";

setLanguage("ru");

const credentials = { baseUrl: "https://vikunja.example/subpath", token: "dummy-secret-token" };
const maxResponseBytes = 16 * 1024 * 1024;

test("mobile native transport loads paginated projects with authenticated GET", async () => {
  const projects = [
    { id: 9, title: "Проект 📝", identifier: "DEMO" },
    { id: 10, title: "Работа", identifier: "WORK" },
  ];
  const get = createMobileTransport(credentials, async (params) => {
    const url = new URL(params.url);
    assert.equal(url.origin + url.pathname, credentials.baseUrl + "/api/v2/projects");
    assert.equal(params.method, "GET");
    assert.equal(params.headers?.Authorization, "Bearer " + credentials.token);
    assert.equal(params.headers?.Accept, "application/json");
    assert.equal(params.body, undefined);
    assert.equal(url.searchParams.get("per_page"), "1");
    const page = Number(url.searchParams.get("page"));
    assert.ok(page === 1 || page === 2);
    return {
      status: 200,
      text: JSON.stringify({ items: [projects[page - 1]], total: 2, total_pages: 2 }),
    };
  });
  assert.deepEqual(await new VikunjaApi(get, credentials, 1).projects(), projects);
});

test("mobile rejects paths outside API v2 before invoking the native request", async () => {
  let requests = 0;
  const get = createMobileTransport(credentials, async () => {
    requests++;
    return { status: 200, text: "{}" };
  });
  for (const path of ["/api/v1/projects", "/api/v2/../projects", "https://other.example/api/v2/projects"]) {
    await assert.rejects(get(path), /Некорректный путь API/);
  }
  assert.equal(requests, 0);
});

test("mobile HTTP failures retain status-specific messages without native errors or response secrets", async () => {
  const statuses: [number, RegExp][] = [
    [401, /отклонила токен \(401\)/],
    [403, /Нет прав.*403/],
    [422, /HTTP 422/],
    [429, /частоту запросов \(429\)/],
    [500, /HTTP 500/],
  ];
  for (const [status, expected] of statuses) {
    const get = createMobileTransport(credentials, async (params) => {
      // Match requestUrl's documented default: HTTP errors throw unless disabled.
      if (params.throw !== false) throw new Error("native error: " + credentials.token);
      return { status, text: JSON.stringify({ detail: "response-secret", token: credentials.token }) };
    });
    await assert.rejects(new VikunjaApi(get, credentials).projects(), (error: Error) => {
      assert.ok(error instanceof UserError);
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /response-secret|dummy-secret-token|native error/);
      return true;
    });
  }
});

test("mobile reports a redirect only when the native API exposes its status", async () => {
  const get = createMobileTransport(credentials, async () => ({ status: 302, text: "redirect-secret" }));
  await assert.rejects(get("/api/v2/projects"), (error: Error) => {
    assert.match(error.message, /перенаправление/);
    assert.doesNotMatch(error.message, /redirect-secret/);
    return true;
  });
});

test("mobile redacts both synchronous native exceptions and rejected requests", async () => {
  for (const synchronous of [true, false]) {
    const get = createMobileTransport(credentials, () => {
      const error = new Error(credentials.baseUrl + "?token=" + credentials.token);
      if (synchronous) throw error;
      return Promise.reject(error);
    });
    await assert.rejects(get("/api/v2/projects"), (error: Error) => {
      assert.ok(error instanceof UserError);
      assert.match(error.message, /Нет связи с Vikunja/);
      assert.doesNotMatch(error.message, /dummy-secret-token|vikunja\.example/);
      return true;
    });
  }
});

test("mobile rejects invalid JSON without exposing its contents", async () => {
  const get = createMobileTransport(credentials, async () => ({ status: 200, text: "invalid-json " + credentials.token }));
  await assert.rejects(get("/api/v2/projects"), (error: Error) => {
    assert.ok(error instanceof UserError);
    assert.match(error.message, /некорректный JSON/);
    assert.doesNotMatch(error.message, /invalid-json|dummy-secret-token/);
    return true;
  });
});

test("mobile rejects valid JSON with the wrong API envelope at the consumer boundary", async () => {
  const get = createMobileTransport(credentials, async () => ({ status: 200, text: "[]" }));
  await assert.rejects(new VikunjaApi(get, credentials).projects(), /Неожиданный формат/);
});

test("mobile enforces the 16 MiB decoded UTF-8 limit, including multi-byte characters", async () => {
  for (const character of ["a", "я", "界", "📝", "\ud800"]) {
    const bytes = Buffer.byteLength(character, "utf8");
    const text = '"' + character.repeat(Math.floor((maxResponseBytes - 2) / bytes) + 1) + '"';
    const get = createMobileTransport(credentials, async () => ({ status: 200, text }));
    await assert.rejects(get("/api/v2/projects"), /Ответ Vikunja слишком большой/);
  }
});

test("mobile accepts a JSON response exactly at the byte limit", async () => {
  const value = "a".repeat(maxResponseBytes - 2);
  const get = createMobileTransport(credentials, async () => ({ status: 200, text: '"' + value + '"' }));
  assert.equal((await get("/api/v2/projects")).data, value);
});

test("mobile timeout bounds waiting without cancelling or consuming a late native response", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let complete!: (response: { status: number; text: string }) => void;
  let readLateBody = false;
  let requests = 0;
  const native = new Promise<{ status: number; text: string }>((resolve) => { complete = resolve; });
  const get = createMobileTransport(credentials, () => { requests++; return native; }, 30);
  const pending = get("/api/v2/projects");
  let settled = false;
  const rejected = assert.rejects(pending, /Нет связи с Vikunja/).then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(requests, 1);
  t.mock.timers.tick(29);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await rejected;
  complete({ status: 200, get text() { readLateBody = true; return "{}"; } });
  await native;
  await Promise.resolve();
  assert.equal(readLateBody, false);
});

test("mobile timeout also handles a late native rejection without replacing the visible error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail!: (error: Error) => void;
  const native = new Promise<{ status: number; text: string }>((_resolve, reject) => { fail = reject; });
  const get = createMobileTransport(credentials, () => native, 30);
  const rejected = assert.rejects(get("/api/v2/projects"), (error: Error) => {
    assert.match(error.message, /Нет связи с Vikunja/);
    assert.doesNotMatch(error.message, /dummy-secret-token/);
    return true;
  });
  t.mock.timers.tick(30);
  await rejected;
  fail(new Error(credentials.token));
  await Promise.resolve();
  await Promise.resolve();
});
