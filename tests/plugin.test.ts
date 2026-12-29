/// <reference lib="es2024.promise" />
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { parse } from "yaml";

let compiled:string;
before(async()=>{
  const result=await build({entryPoints:["src/main.ts"],bundle:true,write:false,
    platform:"node",format:"cjs",target:"es2022",external:["obsidian"]});
  compiled=result.outputFiles[0]!.text;
});
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function setup(mobile = false, data: unknown = null,
  requestUrl?: (request: {url: string}) => Promise<{status: number; text: string}>,
  language = "ru", legacy = false) {
  const window=new Window();
  Object.defineProperty(window.document,"hidden",{value:false,configurable:true});
  Object.assign(window.HTMLElement.prototype,{isShown(){return true;}});
  const timers=new Map<number,()=>void>();
  let timerId=0;
  class Component {
    loaded=false;
    load(){if(!this.loaded){this.loaded=true;(this as any).onload?.();}}
    unload(){if(this.loaded){this.loaded=false;(this as any).onunload?.();}}
  }
  const notices:string[]=[];
  class MarkdownRenderChild extends Component {constructor(public containerEl:HTMLElement){super();}}
  class Plugin extends Component {
    app={};
    processor:any;
    saved:any;
    async loadData(){return data;}
    async saveData(data:any){this.saved=data;}
    addSettingTab(){}
    registerMarkdownCodeBlockProcessor(language:string,callback:any){
      assert.equal(language,"vikunja");this.processor=callback;
    }
  }
  class PluginSettingTab {constructor(_app:any,_plugin:any){}}
  const module={exports:{} as any};
  const require=createRequire(process.cwd()+"/package.json");
  runInNewContext(compiled,{
    module,exports:module.exports,
    require:(name:string)=>{
      if (name === "obsidian") return {
        Plugin,MarkdownRenderChild,PluginSettingTab,Setting:class {},
        Notice:class {constructor(message:string){notices.push(message);}},parseYaml:parse,
        Platform:{isMobileApp:mobile},requestUrl,
        getLanguage: legacy ? undefined : () => language,
        moment: {locale: () => legacy ? language : "de"},
      };
      if (mobile) throw new Error("Android cannot load " + name);
      return require(name);
    },
    window:{setInterval:(fn:()=>void,_delay:number)=>{const id=++timerId;timers.set(id,fn);return id;},
      clearInterval:(id:number)=>timers.delete(id)},
    URL,...(mobile ? {} : {Buffer}),setTimeout,clearTimeout,console,
  });
  const plugin=new module.exports.default();
  await plugin.onload();
  plugin.loaded=true;
  const mount=(source="project: DEMO")=>{
    const root=window.document.createElement("div");
    window.document.body.append(root);
    let child:any;
    plugin.processor(source,root,{sourcePath:"Контекст.md",addChild(value:any){child=value;value.load();}});
    return {root:root as unknown as HTMLElement,child};
  };
  return {plugin,mount,timers,window,notices};
}
test("validation follows the Obsidian language on desktop and mobile", async () => {
  for (const [language, expected] of [
    ["ru", "Укажите проект"], ["ru-RU", "Укажите проект"], ["en", "Specify a project"],
    ["en-GB", "Specify a project"], ["fr", "Specify a project"],
  ] as const) {
    for (const mobile of [false, true]) {
      for (const legacy of [false, true]) {
        const {mount} = await setup(mobile, null, undefined, language, legacy);
        assert.ok(mount("").root.textContent?.startsWith(expected), `${language}, mobile=${mobile}, legacy=${legacy}`);
      }
    }
  }
});
test("плагин регистрирует кодовый блок, загружает данные и очищает таймеры при закрытии", async()=>{
  const {plugin,mount,timers}=await setup();
  let calls=0;
  plugin.service={load:async()=>{calls++;return {error:"Test offline"};},clear(){}};
  const {root,child}=mount();
  await tick();
  assert.match(root.textContent!,/Test offline/);
  assert.equal(timers.size,1);
  for(const fn of timers.values())fn();
  await tick();
  assert.equal(calls,2);
  child.unload();
  assert.equal(timers.size,0);
  assert.equal(plugin.blocks.size,0);
  plugin.onunload();
});
test("закрытый блок не перерисовывается после завершения запроса", async()=>{
  const {plugin,mount,timers}=await setup();
  let finish!:(value:any)=>void;
  plugin.service={load:()=>new Promise(resolve=>{finish=resolve;}),clear(){}};
  const {root,child}=mount();
  child.unload();
  const previous=root.innerHTML;
  finish({error:"Late response"});
  await tick();
  assert.equal(root.innerHTML,previous);
  assert.equal(timers.size,0);
});
test("ошибочный YAML и путь к credentials в блоке не запускают запросы", async()=>{
  const {plugin,mount,timers}=await setup();
  plugin.service={load:async()=>{throw new Error("must not run");},clear(){}};
  assert.match(mount("project: [").root.textContent!,/Некорректный YAML/);
  assert.match(mount("project: DEMO\ncredentialPath: /etc/passwd").root.textContent!,/разрешены только/);
  assert.equal(timers.size,0);
});
test("сохранение файлового режима удаляет ручной токен и сбрасывает блоки", async()=>{
  const {plugin,mount,timers}=await setup();
  let cleared=0;
  plugin.service={load:async()=>({}),clear(){cleared++;}};
  mount();
  await plugin.applySettings({credentialMode:"file",serverUrl:"https://manual.example",
    apiToken:"secret",credentialPath:"/tmp/file.env",refreshSeconds:120});
  assert.equal(plugin.saved.apiToken,"");
  assert.equal(plugin.saved.serverUrl,"");
  assert.equal(cleared,1);
  assert.equal(timers.size,1);
  plugin.onunload();
  assert.equal(timers.size,0);
});
test("скрытое окно не запускает фоновый опрос", async()=>{
  const {plugin,mount,timers,window}=await setup();
  let calls=0;
  plugin.service={load:async()=>{calls++;return {};},clear(){}};
  mount();
  await tick();
  Object.defineProperty(window.document,"hidden",{value:true,configurable:true});
  for(const fn of timers.values())fn();
  await tick();
  assert.equal(calls,1);
  plugin.onunload();
});

test("автоматическое обновление блока сохраняет раскрытую To-Do", async()=>{
  const {plugin,mount,timers}=await setup();
  let calls=0;
  plugin.service={load:async(config:any)=>{
    calls++;
    assert.equal(config.columns.join(","),"Doing,Review,To-Do");
    return {snapshot:{project:{id:9,title:"Пример",identifier:"DEMO"},baseUrl:"https://tasks.example",
      updatedAt:Date.now(),warnings:[],groups:[{id:43,title:"To-Do",tasks:[]}]}};
  },clear(){}};
  const {root}=mount();
  await tick();
  root.querySelector("button")!.click();
  assert.equal(root.querySelector(".vkc-group-body")!.hasAttribute("hidden"),false);
  for(const fn of timers.values())fn();
  await tick();
  assert.equal(calls,2);
  assert.equal(root.querySelector(".vkc-toggle")!.textContent,"Свернуть");
  assert.equal(root.querySelector(".vkc-group-body")!.hasAttribute("hidden"),false);
  plugin.onunload();
});

test("Android загружает задачи без Node.js и сохраняет ссылку Vikunja", async()=>{
  const page=(items:unknown[])=>({items,total:items.length,total_pages:1});
  const responses:Record<string,unknown>={
    "/api/v2/projects":page([{id:9,title:"Проект",identifier:"DEMO"}]),
    "/api/v2/projects/9/views":page([{id:52,title:"Kanban",view_kind:"kanban"}]),
    "/api/v2/projects/9/views/52/buckets":page([{id:44,title:"Doing"}]),
    "/api/v2/projects/9/views/52/buckets/tasks":{items:[{id:44,count:1,tasks:[
      {id:160,title:"Проверить пример",identifier:"DEMO-14",position:1},
    ]}]},
  };
  const {plugin,mount}=await setup(true,{
    credentialMode:"manual",serverUrl:"https://tasks.example",apiToken:"test-token",
  },async request=>{
    const url=new URL(request.url);
    const body=responses[url.pathname];
    assert.ok(body,"unexpected request: "+url.pathname);
    return {status:200,text:JSON.stringify(body)};
  });
  const {root}=mount("project: DEMO\ncolumns: [Doing]");
  await tick();
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"Проверить пример");
  assert.equal(root.querySelector(".vkc-task-link")!.getAttribute("href"),"https://tasks.example/tasks/160");
  plugin.onunload();
});

test("Android с desktop-путём к env предлагает ручное подключение, не загружая Node.js", async()=>{
  const {plugin,mount}=await setup(true,{credentialMode:"file",credentialPath:"/desktop/credentials.env"});
  const {root}=mount();
  await tick();
  assert.match(root.textContent!,/На Android внешний файл подключения недоступен/);
  assert.equal(root.querySelector(".vkc-task-link"),null);
  plugin.onunload();
});

function projectState(code: string, generation = 0) {
  return { snapshot: {
    project: { id: code === "DEMO" ? 9 : 2, title: "Проект " + code, identifier: code },
    baseUrl: "https://tasks.example", updatedAt: 1794466800000 + generation * 1000, warnings: [],
    groups: [
      { id: 44, title: "Doing", tasks: [{ id: 1, title: code + " работа " + generation, identifier: code + "-1", position: 1 }] },
      { id: 43, title: "To-Do", tasks: [{ id: 2, title: code + " план " + generation, identifier: code + "-2", position: 1 }] },
    ],
  } };
}

test("вкладки загружаются одновременно, поздний ответ и ошибка другого проекта не подменяют выбранный", async()=>{
  const {plugin,mount}=await setup();
  const pending=new Map<string,(value:any)=>void>();
  plugin.service={load:(config:any)=>{
    const {promise,resolve}=Promise.withResolvers<unknown>();
    pending.set(config.project,resolve);
    return promise;
  },clear(){}};
  const {root}=mount("project: [DEMO, TEAM, LAB]");
  assert.deepEqual([...pending.keys()],["DEMO","TEAM","LAB"]);
  const tabs=root.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  assert.equal(tabs[0]!.getAttribute("aria-selected"),"true");
  tabs[1]!.click();
  pending.get("TEAM")!(projectState("TEAM"));
  await tick();
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"TEAM работа 0");
  pending.get("LAB")!({error:"Нет доступа к LAB"});
  pending.get("DEMO")!(projectState("DEMO"));
  await tick();
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"TEAM работа 0");
  assert.equal(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent,"TEAM");
  assert.equal(root.querySelector(".vkc-updated time")!.getAttribute("datetime"),
    new Date(projectState("TEAM").snapshot.updatedAt).toISOString());
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2]!.click();
  assert.match(root.textContent!,/Нет доступа к LAB/);
  assert.equal(root.querySelector(".vkc-task-title"),null);
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0]!.click();
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"DEMO работа 0");
  plugin.onunload();
});

test("все проекты обновляются вручную и по таймеру, раскрытие независимо и сбрасывается при открытии", async()=>{
  const {plugin,mount,timers}=await setup();
  const calls:{code:string;force:boolean}[]=[];
  let generation=0;
  plugin.service={load:async(config:any,force:boolean)=>{
    calls.push({code:config.project,force});
    return projectState(config.project,generation);
  },clear(){}};
  const {root,child}=mount("project: [DEMO, TEAM]");
  await tick();
  root.querySelector<HTMLButtonElement>(".vkc-toggle")!.click();
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
  assert.equal(root.querySelector<HTMLElement>(".vkc-group-body")!.hidden,true);
  generation=1;
  root.querySelector<HTMLButtonElement>(".vkc-refresh")!.click();
  await tick();
  assert.deepEqual(calls.slice(2),[{code:"DEMO",force:true},{code:"TEAM",force:true}]);
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"TEAM работа 1");
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0]!.click();
  assert.equal(root.querySelector<HTMLElement>(".vkc-group-body")!.hidden,false);
  assert.match(root.querySelector(".vkc-group-body")!.textContent!,/DEMO план 1/);
  generation=2;
  for(const fn of timers.values()) fn();
  await tick();
  assert.deepEqual(calls.slice(4),[{code:"DEMO",force:true},{code:"TEAM",force:true}]);
  assert.match(root.querySelector(".vkc-group-body")!.textContent!,/DEMO план 2/);
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
  assert.equal(root.querySelector<HTMLElement>(".vkc-group-body")!.hidden,true);
  child.unload();
  const reopened=mount("project: [DEMO, TEAM]").root;
  await tick();
  assert.equal(reopened.querySelector('[role="tab"][aria-selected="true"]')!.textContent,"DEMO");
  assert.equal(reopened.querySelector<HTMLElement>(".vkc-group-body")!.hidden,true);
  plugin.onunload();
});

test("смена подключения отбрасывает незавершённые ответы всех проектов", async()=>{
  const {plugin,mount}=await setup();
  const pending:{code:string;finish:(value:any)=>void}[]=[];
  plugin.service={load:(config:any)=>{
    const {promise,resolve}=Promise.withResolvers<unknown>();
    pending.push({code:config.project,finish:resolve});
    return promise;
  },clear(){}};
  const {root}=mount("project: [DEMO, TEAM]");
  await plugin.applySettings({credentialMode:"manual",serverUrl:"https://new.example",
    apiToken:"new-token",credentialPath:"",refreshSeconds:60});
  pending[2]!.finish(projectState("DEMO",1));
  pending[3]!.finish(projectState("TEAM",1));
  await tick();
  pending[0]!.finish(projectState("DEMO",0));
  pending[1]!.finish(projectState("TEAM",0));
  await tick();
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"DEMO работа 1");
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"TEAM работа 1");
  plugin.onunload();
});
