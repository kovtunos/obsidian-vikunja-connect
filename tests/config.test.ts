import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { parseBlock, normalizeSettings } from "../src/config";
import { parseCredentialFile, readCredentials, validateCredentials } from "../src/credentials";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_SETTINGS } from "../src/config";
import { setLanguage } from "../src/i18n";

setLanguage("ru");

test("минимальный блок и YAML-список колонок", () => {
  assert.deepEqual(parseBlock(parse("project: demo")), { projects: ["DEMO"], columns: ["Doing", "Review", "To-Do"] });
  assert.deepEqual(parseBlock(parse("project: LAB\ncolumns: [To-Do, Doing]")),
    { projects: ["LAB"], columns: ["To-Do", "Doing"] });
  assert.deepEqual(parseBlock({project:"DEMO",columns:["Doing","Review"]}).columns,["Doing","Review"]);
});
test("список проектов нормализуется с сохранением порядка и общими колонками", () => {
  assert.deepEqual(parseBlock(parse("project: [DEMO, TEAM, APP, LAB, DOCS]")),
    { projects: ["DEMO", "TEAM", "APP", "LAB", "DOCS"], columns: ["Doing", "Review", "To-Do"] });
  assert.deepEqual(parseBlock({project:[" team ", "demo", " ApP2 "], columns:[" Review ", "Doing"]}),
    { projects: ["TEAM", "DEMO", "APP2"], columns: ["Review", "Doing"] });
  assert.deepEqual(parseBlock({project:[" demo "]}),
    { projects: ["DEMO"], columns: ["Doing", "Review", "To-Do"] });
  assert.deepEqual(parseBlock({project:" demo "}),
    { projects: ["DEMO"], columns: ["Doing", "Review", "To-Do"] });
});
test("пустые, повторяющиеся и невалидные списки проектов отклоняются", () => {
  for (const project of [[], ["DEMO", "DEMO"], ["demo", " DEMO "], [null], [undefined],
    [9], [true], [{}], [["DEMO"]], [""], ["   "], ["DEMO", "../TEAM"],
    ["DEMO", "TEAM-1"], ["DEMO", "КОД"], ["DEMO", 9]]) {
    assert.throws(() => parseBlock({project}));
  }
});
test("некорректные и опасные параметры блока отклоняются", () => {
  for (const input of [null, [], "DEMO", {}, {project:9}, {project:"../DEMO"},
    {project:"DEMO", columns:[]}, {project:"DEMO", columns:"Doing, Review"},
    {project:"DEMO", columns:["Doing", "Doing"]}, {project:"DEMO", columns:[null]},
    {project:"DEMO", credentialPath:"/etc/passwd"}, {project:"DEMO", token:"secret"},
    {project:"DEMO", serverUrl:"https://evil.example"}]) {
    assert.throws(() => parseBlock(input));
  }
});
test("невалидные сохранённые настройки заменяются безопасными значениями", () => {
  assert.equal(normalizeSettings({refreshSeconds:NaN}).refreshSeconds, 60);
  assert.equal(normalizeSettings({refreshSeconds:0}).refreshSeconds, 60);
  assert.equal(normalizeSettings(null).credentialMode, "manual");
});
test("env: BOM, CRLF, комментарии, export, кавычки и знак = в токене", () => {
  assert.deepEqual(parseCredentialFile('\uFEFF# comment\r\nexport VIKUNJA_URL = "https://tasks.example/sub/"\r\nVIKUNJA_TOKEN=\'abc=def\'\r\n'),
    {baseUrl:"https://tasks.example/sub", token:"abc=def"});
});
test("env: дубли, незакрытые кавычки, неправильный URL, пустой токен", () => {
  for (const text of ["VIKUNJA_URL=https://tasks.example\nVIKUNJA_TOKEN=",
    "VIKUNJA_URL=javascript:alert(1)\nVIKUNJA_TOKEN=abc",
    "VIKUNJA_URL=https://tasks.example\nVIKUNJA_TOKEN=abc\nVIKUNJA_TOKEN=def",
    'VIKUNJA_URL="https://tasks.example\nVIKUNJA_TOKEN=abc', "bad line"]) {
    assert.throws(() => parseCredentialFile(text));
  }
  assert.throws(() => validateCredentials("https://user:pass@tasks.example", "abc"));
  assert.throws(() => validateCredentials("https://tasks.example?token=x", "abc"));
});
test("env не интерполирует переменные и не выполняет команды", () => {
  const c = parseCredentialFile("VIKUNJA_URL=https://tasks.example\nVIKUNJA_TOKEN=$(whoami)");
  assert.equal(c.token, "$(whoami)");
});
test("файловый источник читается заново, не использует ручной fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vkc-"));
  const path = join(dir, "credentials.env");
  const settings = {...DEFAULT_SETTINGS, credentialMode:"file" as const, credentialPath:path,
    serverUrl:"https://fallback.example", apiToken:"fallback"};
  try {
    await assert.rejects(readCredentials(settings));
    await writeFile(path, "VIKUNJA_URL=https://tasks.example\nVIKUNJA_TOKEN=one", {mode:0o600});
    assert.equal((await readCredentials(settings)).token, "one");
    await writeFile(path, "VIKUNJA_URL=https://tasks.example\nVIKUNJA_TOKEN=two");
    assert.equal((await readCredentials(settings)).token, "two");
    await writeFile(path, "x".repeat(65537));
    await assert.rejects(readCredentials(settings), /64/);
    await mkdir(join(dir, "directory"));
    await assert.rejects(readCredentials({...settings,credentialPath:join(dir,"directory")}));
    await assert.rejects(readCredentials({...settings,credentialPath:"relative.env"}), /абсолютный/);
  } finally { await rm(dir, {recursive:true,force:true}); }
});
