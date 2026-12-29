import test from "node:test";
import assert from "node:assert/strict";
import { TaskService } from "../src/service";
import { DEFAULT_SETTINGS, UserError } from "../src/config";
import { Snapshot } from "../src/api";
import { setLanguage } from "../src/i18n";

setLanguage("ru");

const config={project:"DEMO",columns:["Doing","Review"]};
const credentials={baseUrl:"https://tasks.example",token:"secret"};
const snapshot = (): Snapshot => ({project:{id:9,title:"Пример",identifier:"DEMO"},
  groups:[],warnings:[],baseUrl:credentials.baseUrl,updatedAt:Date.now()});
function deferred<T>() {
  let resolve!: (value:T)=>void;
  const promise=new Promise<T>(r=>{resolve=r;});
  return {promise,resolve};
}
test("параллельные одинаковые блоки используют один запрос, свежий кэш не запрашивается заново", async () => {
  let calls=0;
  const pending=deferred<Snapshot>();
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>credentials,()=>({snapshot:async()=>{calls++;return pending.promise;}}));
  const a=service.load(config);
  const b=service.load(config);
  pending.resolve(snapshot());
  assert.deepEqual(await a,await b);
  await service.load(config);
  assert.equal(calls,1);
  await service.load(config,true);
  assert.equal(calls,2);
});
test("ошибка оставляет последний результат и отметку устаревания до успешной загрузки", async () => {
  let fail=false;
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>credentials,()=>({snapshot:async()=>{
    if(fail) throw new UserError("offline"); return snapshot();
  }}));
  const good=await service.load(config);
  fail=true;
  const stale=await service.load(config,true);
  assert.equal(stale.snapshot,good.snapshot);
  assert.equal(stale.error,"offline");
  assert.equal((await service.load(config)).error,"offline");
  fail=false;
  assert.equal((await service.load(config,true)).error,undefined);
});
test("ошибка чтения файла не запускает ручной fallback", async () => {
  let fileFails=false,calls=0;
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>{
    if(fileFails) throw new UserError("file missing");return credentials;
  },()=>({snapshot:async()=>{calls++;return snapshot();}}));
  await service.load(config);
  fileFails=true;
  const state=await service.load(config,true);
  assert.equal(calls,1);
  assert.ok(state.snapshot);
  assert.equal(state.error,"file missing");
});
test("смена сервера или токена не оставляет старые задачи в кэше", async () => {
  let current=credentials,fail=false;
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>current,()=>({snapshot:async()=>{
    if(fail)throw new UserError("denied");return snapshot();
  }}));
  await service.load(config);
  current={...credentials,token:"new-secret"};
  fail=true;
  assert.equal((await service.load(config,true)).snapshot,undefined);
});
test("сброс настроек отбрасывает результат уже запущенного запроса", async () => {
  const pending=deferred<Snapshot>();
  const started=deferred<void>();
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>credentials,()=>({snapshot:async()=>{
    started.resolve();return pending.promise;
  }}));
  const result=service.load(config);
  await started.promise;
  service.clear();
  pending.resolve(snapshot());
  assert.deepEqual(await result,{});
});
test("неожиданные ошибки не выводят секреты", async () => {
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>{throw new Error("token=secret");});
  assert.doesNotMatch((await service.load(config)).error!,/secret/);
});
test("новый экземпляр сервиса не имеет дискового кэша", async () => {
  const service=new TaskService(()=>DEFAULT_SETTINGS,async()=>{throw new UserError("offline");});
  assert.equal((await service.load(config)).snapshot,undefined);
});
