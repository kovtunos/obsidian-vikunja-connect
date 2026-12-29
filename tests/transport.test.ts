import test from "node:test";
import assert from "node:assert/strict";
import { createServer, RequestListener } from "node:http";
import { AddressInfo } from "node:net";
import { once } from "node:events";
import { createTransport } from "../src/transport";
import { VikunjaApi } from "../src/api";
import { setLanguage } from "../src/i18n";

setLanguage("ru");

async function server(handler: RequestListener) {
  const instance=createServer(handler);
  const listening=once(instance,"listening");
  instance.listen(0,"127.0.0.1");
  await listening;
  const url="http://127.0.0.1:"+(instance.address() as AddressInfo).port;
  return {url,close:async()=>{
    const closed=once(instance,"close");
    instance.closeAllConnections();
    instance.close();
    await closed;
  }};
}
test("только GET с токеном читает проекты через native v2 envelope", async () => {
  const s=await server((req,res)=>{
    assert.equal(req.method,"GET");
    assert.equal(req.headers.authorization,"Bearer dummy-token");
    res.end(JSON.stringify({items:[{id:9,title:"Проект",identifier:"DEMO"}],total:1,page:1,per_page:50,total_pages:1}));
  });
  try {
    const credentials={baseUrl:s.url,token:"dummy-token"};
    const projects=await new VikunjaApi(createTransport(credentials),credentials).projects();
    assert.deepEqual(projects,[{id:9,title:"Проект",identifier:"DEMO"}]);
  } finally {await s.close();}
});
test("старые и выходящие из API пути не отправляют запросы", async () => {
  let requests=0;
  const s=await server((_req,res)=>{requests++;res.end("{}");});
  try {
    const get=createTransport({baseUrl:s.url,token:"dummy-token"});
    await assert.rejects(get("/api/v1/projects"));
    await assert.rejects(get("/api/v2/../projects"));
    assert.equal(requests,0);
  } finally {await s.close();}
});
test("перенаправления не выполняются и токен не отправляется другому серверу", async () => {
  let leaked=0;
  const target=await server((_req,res)=>{leaked++;res.end("[]");});
  const source=await server((_req,res)=>{
    res.writeHead(302,{Location:target.url+"/api/v2/projects"});res.end();
  });
  try {
    await assert.rejects(createTransport({baseUrl:source.url,token:"dummy-token"})("/api/v2/projects"),/перенаправление/);
    assert.equal(leaked,0);
  } finally {await source.close();await target.close();}
});
test("ошибки problem+json не выводят тело ответа с секретами", async () => {
  for(const status of [401,403,422,429,500]) {
    const s=await server((_req,res)=>{
      res.writeHead(status,{"Content-Type":"application/problem+json"});
      res.end(JSON.stringify({status,detail:"secret=do-not-show"}));
    });
    try {
      await assert.rejects(createTransport({baseUrl:s.url,token:"dummy-token"})("/api/v2/projects"),(error:Error)=>{
        assert.doesNotMatch(error.message,/do-not-show|dummy-token/);
        assert.match(error.message,new RegExp(String(status)));
        return true;
      });
    } finally {await s.close();}
  }
});
test("невалидный JSON отклоняется", async () => {
  const s=await server((_req,res)=>{res.end("invalid");});
  try {await assert.rejects(createTransport({baseUrl:s.url,token:"dummy-token"})("/api/v2/projects"),/некорректный JSON/);}
  finally {await s.close();}
});
test("общий тайм-аут прерывает зависший запрос", async () => {
  const s=await server(()=>{});
  try {
    await assert.rejects(createTransport({baseUrl:s.url,token:"dummy-token"},30)("/api/v2/projects"),/связи/);
  } finally {await s.close();}
});
test("desktop ограничивает ответ 16 МиБ до разбора JSON", async () => {
  const body = Buffer.alloc(16 * 1024 * 1024 + 1, "a");
  const s = await server((_req, res) => { res.end(body); });
  try {
    await assert.rejects(createTransport({baseUrl:s.url,token:"dummy-token"})("/api/v2/projects"), /Ответ Vikunja слишком большой/);
  } finally { await s.close(); }
});
test("desktop сетевые ошибки скрывают адрес и токен", async () => {
  const s = await server((req) => { req.socket.destroy(); });
  try {
    await assert.rejects(createTransport({baseUrl:s.url,token:"dummy-token"})("/api/v2/projects"), (error: Error) => {
      assert.match(error.message, /Нет связи с Vikunja/);
      assert.doesNotMatch(error.message, /dummy-token|127\.0\.0\.1/);
      return true;
    });
  } finally { await s.close(); }
});
