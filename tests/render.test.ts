import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { renderBlock, dueDateInfo } from "../src/render";
import { Snapshot } from "../src/api";
import { setLanguage } from "../src/i18n";

setLanguage("ru");

function setup() {
  const window=new Window();
  const root=window.document.createElement("div");
  window.document.body.append(root);
  return {window,root:root as unknown as HTMLElement};
}
function snapshot(): Snapshot {
  return {project:{id:9,title:"Пример",identifier:"DEMO"},baseUrl:"https://tasks.example",
    updatedAt:Date.now(),warnings:["Колонка «Review» отсутствует."],
    groups:[{id:44,title:"Doing",tasks:[{id:148,title:'<img src=x onerror="alert(1)">',
      identifier:"DEMO-4",position:1,dueDate:"2026-01-01T00:00:00Z"}]},
      {id:45,title:"Empty",tasks:[]}]};
}
test("English controls and local dates preserve Vikunja names and identifiers", t => {
  setLanguage("en");
  t.after(() => setLanguage("ru"));
  const {root}=setup();
  const data=snapshot();
  const local=new Date(2001,10,23,0,15);
  data.updatedAt=local.getTime();
  data.groups=[{id:44,title:"В работе",tasks:[{id:148,title:"Обновить",identifier:"ПЛАН-4",
    position:1,dueDate:local.toISOString()}]}];
  const projects=[{code:"ПЛАН",title:"Проекты"},{code:"DEMO"}];
  renderBlock(root,"ПЛАН",{snapshot:data},false,()=>{},undefined,{projects,select:()=>{}});
  assert.equal(root.querySelector('[role="tablist"]')!.getAttribute("aria-label"),"Projects");
  const tab=root.querySelector<HTMLButtonElement>('[role="tab"]')!;
  assert.equal(tab.textContent,"ПЛАН");
  assert.equal(tab.title,"Проекты");
  assert.equal(root.querySelector("h4")!.textContent,"В работе · 1");
  assert.equal(root.querySelector(".vkc-task-title")!.textContent,"Обновить");
  assert.equal(root.querySelector(".vkc-task-code")!.textContent,"ПЛАН-4");
  const due=root.querySelector<HTMLTimeElement>(".vkc-due")!;
  assert.equal(due.textContent,"11/23/2001");
  assert.equal(due.getAttribute("aria-label"),"Overdue: 11/23/2001");
  assert.equal(due.dateTime,local.toISOString());
  assert.equal(root.querySelector(".vkc-updated")!.textContent,"Updated: "+local.toLocaleString("en"));
  assert.equal(root.querySelector(".vkc-refresh")!.textContent,"Refresh");
});
test("DOM: список, ссылки, срок, пустая группа и предупреждение", () => {
  const {root}=setup();
  renderBlock(root,"DEMO",{snapshot:snapshot()},false,()=>{});
  assert.equal(root.querySelectorAll("li").length,1);
  assert.equal(root.querySelector("a")!.href,"https://tasks.example/tasks/148");
  assert.equal(root.querySelector("a")!.rel,"noopener noreferrer");
  assert.equal(root.querySelectorAll(".vkc-due").length,1);
  assert.equal(root.querySelector(".vkc-empty")!.textContent,"Нет задач");
  assert.match(root.textContent!,/Review.*отсутствует/);
  assert.equal(root.querySelectorAll("img, script").length,0);
  assert.match(root.querySelector(".vkc-task-title")!.textContent!,/<img/);
  assert.equal(root.querySelectorAll("input[type=checkbox]").length,0);
});
test("DOM: заголовок проекта скрыт, время и кнопка находятся внизу", () => {
  const {root}=setup();
  for (const state of [{snapshot:snapshot()}, {error:"Нет доступа"}, {}]) {
    renderBlock(root,"DEMO",state,false,()=>{});
    assert.equal(root.querySelector(".vkc-project, .vkc-header"),null);
    assert.doesNotMatch(root.textContent!,/DEMO · Пример/);
    const footer=root.lastElementChild!;
    assert.equal(footer.className,"vkc-footer");
    assert.ok(footer.querySelector("button"));
    assert.equal(root.getAttribute("aria-label"),"Задачи проекта DEMO");
    if ("snapshot" in state) {
      assert.ok(footer.querySelector(".vkc-updated time"));
      assert.equal(footer.children[0]!.className,"vkc-updated");
    }
  }
});
test("DOM: stale, ручное обновление и блокировка кнопки во время загрузки", () => {
  const {root}=setup();
  let clicks=0;
  renderBlock(root,"DEMO",{snapshot:snapshot(),error:"Нет сети"},false,()=>{clicks++;});
  assert.match(root.textContent!,/Данные устарели/);
  root.querySelector("button")!.click();
  assert.equal(clicks,1);
  renderBlock(root,"DEMO",{snapshot:snapshot()},true,()=>{clicks++;});
  root.querySelector("button")!.click();
  assert.equal(clicks,1);
  assert.equal(root.getAttribute("aria-busy"),"true");
});
test("DOM: загрузка и ошибка до первого успешного запроса", () => {
  const {root}=setup();
  renderBlock(root,"DEMO",{},true,()=>{});
  assert.match(root.textContent!,/Загрузка задач/);
  renderBlock(root,"DEMO",{error:"Нет доступа"},false,()=>{});
  assert.match(root.textContent!,/Нет доступа/);
  assert.equal(root.querySelectorAll("ul").length,0);
});
test("срок на сегодня не просрочен до следующего дня", () => {
  const now=new Date(2026,10,2,18,0);
  assert.equal(dueDateInfo(new Date(2026,10,2).toISOString(),now).overdue,false);
  assert.equal(dueDateInfo(new Date(2026,10,1).toISOString(),now).overdue,true);
});

test("DOM: To-Do свёрнута, показывает счётчик и раскрывается без запроса", () => {
  const {root}=setup();
  const data=snapshot();
  data.groups.push({id:43,title:"To-Do",tasks:[{id:149,title:"Запланированная задача",identifier:"DEMO-5",position:1}]});
  let refreshes=0;
  renderBlock(root,"DEMO",{snapshot:data},false,()=>{refreshes++;});
  const group=root.querySelector(".is-collapsible")!;
  const toggle=group.querySelector<HTMLButtonElement>(".vkc-toggle")!;
  const body=group.querySelector<HTMLElement>(".vkc-group-body")!;
  assert.equal(group.querySelector("h4")!.textContent,"To-Do · 1");
  assert.equal(toggle.textContent,"Развернуть");
  assert.equal(toggle.getAttribute("aria-expanded"),"false");
  assert.equal(body.hidden,true);
  assert.equal(body.childElementCount,0);
  assert.doesNotMatch(root.textContent!,/Запланированная задача/);
  toggle.click();
  assert.equal(body.hidden,false);
  assert.equal(toggle.textContent,"Свернуть");
  assert.equal(toggle.getAttribute("aria-expanded"),"true");
  assert.equal(body.querySelectorAll("li").length,1);
  assert.equal(body.querySelector("a")!.href,"https://tasks.example/tasks/149");
  toggle.click();
  assert.equal(body.hidden,true);
  assert.equal(toggle.textContent,"Развернуть");
  assert.equal(refreshes,0);
  assert.equal(root.lastElementChild!.className,"vkc-footer");
});

test("DOM: раскрытие сохраняется при обновлении, но не передаётся другому блоку", () => {
  const {root}=setup();
  const ui={expandedGroups:new Set<number>()};
  const data=snapshot();
  data.groups.push({id:43,title:"To-Do",tasks:[]});
  renderBlock(root,"DEMO",{snapshot:data},false,()=>{},ui);
  root.querySelector<HTMLButtonElement>(".vkc-toggle")!.click();
  for (const busy of [true,false]) {
    renderBlock(root,"DEMO",{snapshot:data},busy,()=>{},ui);
    assert.equal(root.querySelector<HTMLElement>(".vkc-group-body")!.hidden,false);
    assert.equal(root.querySelector(".vkc-toggle")!.textContent,"Свернуть");
  }
  const other=setup().root;
  renderBlock(other,"DEMO",{snapshot:data},false,()=>{});
  assert.equal(other.querySelector<HTMLElement>(".vkc-group-body")!.hidden,true);
  root.querySelector<HTMLButtonElement>(".vkc-toggle")!.click();
  renderBlock(root,"DEMO",{snapshot:data},false,()=>{},ui);
  assert.equal(root.querySelector<HTMLElement>(".vkc-group-body")!.hidden,true);
});

test("DOM: пустая To-Do занимает одну строку и раскрывает пустое состояние", () => {
  const {root}=setup();
  const data=snapshot();
  data.groups=[{id:43,title:"To-Do",tasks:[]}];
  renderBlock(root,"DEMO",{snapshot:data},false,()=>{});
  assert.equal(root.querySelector("h4")!.textContent,"To-Do · 0");
  assert.equal(root.querySelector(".vkc-empty"),null);
  root.querySelector<HTMLButtonElement>(".vkc-toggle")!.click();
  assert.equal(root.querySelector(".vkc-empty")!.textContent,"Нет задач");
});

test("DOM: клавиатурный выбор вкладок сохраняет фокус и прокрутку при обновлении", () => {
  const {window,root}=setup();
  const projects=[{code:"DEMO"},{code:"WORK"},{code:"HOME"}];
  let active="DEMO";
  const options={projects,select:(code:string)=>{
    active=code;
    draw();
  }};
  const draw=(busy=false)=>renderBlock(root,active,{snapshot:snapshot()},busy,()=>{},undefined,options);
  draw();
  const list=root.querySelector<HTMLElement>('[role="tablist"]')!;
  const buttons=Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  Object.defineProperty(list,"clientWidth",{value:100});
  buttons.forEach((button,index)=>{
    Object.defineProperty(button,"offsetLeft",{value:index*80});
    Object.defineProperty(button,"offsetWidth",{value:80});
  });
  buttons[0]!.focus();
  const key=(value:string)=>{
    const event=new window.KeyboardEvent("keydown",{key:value,bubbles:true,cancelable:true});
    root.ownerDocument.activeElement!.dispatchEvent(event as unknown as KeyboardEvent);
    assert.equal(event.defaultPrevented,true);
  };
  key("ArrowLeft");
  assert.equal(active,"HOME");
  assert.equal(root.ownerDocument.activeElement,buttons[2]);
  assert.equal(buttons[2]!.tabIndex,0);
  assert.equal(buttons[0]!.tabIndex,-1);
  assert.equal(list.scrollLeft,140);
  for (const busy of [true,false]) {
    draw(busy);
    assert.equal(root.querySelector('[role="tablist"]'),list);
    assert.equal(root.ownerDocument.activeElement,buttons[2]);
    assert.equal(list.scrollLeft,140);
  }
  key("ArrowRight");
  assert.equal(active,"DEMO");
  assert.equal(list.scrollLeft,0);
  key("End");
  assert.equal(active,"HOME");
  key("Home");
  assert.equal(active,"DEMO");
  key("ArrowRight");
  assert.equal(active,"WORK");
  assert.equal(root.ownerDocument.activeElement,buttons[1]);
});

test("DOM: вкладки разных блоков связаны только со своей панелью", () => {
  const {root}=setup();
  const other=root.ownerDocument.createElement("div");
  root.ownerDocument.body.append(other);
  const options={projects:[{code:"DEMO"},{code:"WORK"}],select:()=>{}};
  const ids=new Set<string>();
  for (const block of [root,other]) {
    renderBlock(block,"WORK",{},false,()=>{},undefined,options);
    const panel=block.querySelector<HTMLElement>('[role="tabpanel"]')!;
    const selected=block.querySelector<HTMLElement>('[aria-selected="true"]')!;
    assert.equal(panel.getAttribute("aria-labelledby"),selected.id);
    for (const tab of block.querySelectorAll('[role="tab"]')) {
      assert.equal(tab.getAttribute("aria-controls"),panel.id);
      assert.equal(ids.has(tab.id),false);
      ids.add(tab.id);
    }
    assert.equal(ids.has(panel.id),false);
    ids.add(panel.id);
    assert.equal(block.querySelectorAll(".vikunja-connect").length,0);
  }
});

test("DOM: коды и полные названия вкладок не становятся HTML", () => {
  const {root}=setup();
  const code='<img src=x onerror="alert(1)">';
  const title='<script>alert("title")</script>';
  const projects=[{code},{code:"WORK",title}];
  renderBlock(root,code,{},false,()=>{},undefined,{projects,select:()=>{}});
  const tabs=root.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  assert.equal(tabs[0]!.textContent,code);
  assert.equal(tabs[0]!.title,code);
  assert.equal(tabs[1]!.textContent,"WORK");
  assert.equal(tabs[1]!.title,title);
  projects[0]!.title="Полное название";
  renderBlock(root,code,{},false,()=>{},undefined,{projects,select:()=>{}});
  assert.equal(root.querySelector('[role="tab"]'),tabs[0]);
  assert.equal(tabs[0]!.title,"Полное название");
  assert.equal(root.querySelector("img,script"),null);
});
