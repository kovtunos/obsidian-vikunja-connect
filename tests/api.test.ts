import test from "node:test";
import assert from "node:assert/strict";
import { VikunjaApi } from "../src/api";
import { Transport, ApiResponse } from "../src/transport";
import { setLanguage } from "../src/i18n";

setLanguage("ru");

const credentials = {baseUrl:"https://tasks.example",token:"not-a-real-token"};
const config = {project:"DEMO",columns:["Doing","Review"]};
const project = {id:9,title:"Проект",identifier:"DEMO"};
const projectsPath = "/api/v2/projects?per_page=100&page=";
const viewsPath = "/api/v2/projects/9/views?per_page=100&page=";
const bucketsPath = "/api/v2/projects/9/views/52/buckets?per_page=100&page=";
const tasksPath = "/api/v2/projects/9/views/52/buckets/tasks?per_page=100&page=";
function paginated(items: unknown[], total = items.length, totalPages = 1): ApiResponse {
  return {data:{items,total,total_pages:totalPages,page:1,per_page:100}};
}
function grouped(items: unknown[]): ApiResponse {
  return {data:{items,total:items.length}};
}
function fixture(overrides: Record<string, ApiResponse> = {}): {api: VikunjaApi; calls: string[]} {
  const calls: string[] = [];
  const routes: Record<string, ApiResponse> = {
    [projectsPath+1]: paginated([project]),
    [viewsPath+1]: paginated([{id:51,title:"List",view_kind:"list"},{id:52,title:"Kanban",view_kind:"kanban"}]),
    [bucketsPath+1]: paginated([{id:43,title:"To-Do"},{id:44,title:"Doing"},{id:45,title:"Review"}]),
    [tasksPath+1]: grouped([
      {id:43,count:1,tasks:[{id:1,title:"Hidden",position:1}]},
      {id:44,count:2,tasks:[{id:148,identifier:"DEMO-4",title:"Second",position:20,due_date:"0001-01-01T00:00:00Z"},
        {id:147,identifier:"DEMO-3",title:"First",position:10,due_date:"2026-11-02T00:00:00+03:00"}]},
      {id:45,count:0,tasks:null},
    ]),
    ...overrides,
  };
  const get: Transport = async (path) => {
    calls.push(path);
    const result = routes[path];
    if (!result) throw new Error("Unexpected path " + path);
    return structuredClone(result);
  };
  return {api:new VikunjaApi(get,credentials),calls};
}
test("разрешает код проекта, сортирует карточки, не выводит чужие колонки", async () => {
  const s = await fixture().api.snapshot(config);
  assert.deepEqual(s.groups.map(g=>g.title),["Doing","Review"]);
  assert.deepEqual(s.groups[0]!.tasks.map(t=>t.id),[147,148]);
  assert.equal(s.groups[0]!.tasks[1]!.dueDate,undefined);
  assert.equal(s.groups[0]!.tasks[0]!.dueDate,"2026-11-02T00:00:00+03:00");
  assert.deepEqual(s.warnings,[]);
  assert.equal(s.groups[1]!.tasks.length,0);
});
test("отсутствующая колонка отличается от пустой", async () => {
  const s = await fixture({[bucketsPath+1]:paginated([{id:44,title:"Doing"}])}).api.snapshot(config);
  assert.equal(s.groups.length,1);
  assert.match(s.warnings[0]!,/Review.*отсутствует/);
});
test("неоднозначное название колонки не выбирается случайно", async () => {
  const s = await fixture({[bucketsPath+1]:paginated([{id:44,title:"Doing"},{id:45,title:"Doing"}])})
    .api.snapshot({project:"DEMO",columns:["Doing"]});
  assert.equal(s.groups.length,0);
  assert.match(s.warnings[0]!,/Несколько/);
});
test("два Kanban-представления дают подсказку с именами и ID", async () => {
  const {api,calls} = fixture({[viewsPath+1]:paginated([
    {id:52,title:"Team",view_kind:"kanban"},{id:53,title:"Private",view_kind:"kanban"}])});
  await assert.rejects(api.snapshot(config),/Team \(ID 52\).*Private \(ID 53\)/);
  assert.ok(!calls.some(path=>path.includes("/buckets")));
});
test("нет доски, проекта или уникального кода — явная ошибка", async () => {
  await assert.rejects(fixture({[viewsPath+1]:paginated([])}).api.snapshot(config),/нет Kanban/);
  await assert.rejects(fixture().api.snapshot({...config,project:"MISSING"}),/не найден/);
  await assert.rejects(fixture({[projectsPath+1]:paginated([
    project,{id:10,title:"Other",identifier:"DEMO"}])}).api.snapshot(config),/неоднозначен/);
});
test("страницы проектов и задач не обрываются из-за ограничения размера страницы сервером", async () => {
  const {api} = fixture({
    [projectsPath+1]:paginated([{id:1,title:"Other",identifier:"OTHER"}],2,2),
    [projectsPath+2]:paginated([project],2,2),
    [tasksPath+1]:grouped([{id:43,count:1,tasks:[{id:1,title:"Hidden"}]},{id:44,count:1,tasks:[]}]),
    [tasksPath+2]:grouped([{id:43,count:1,tasks:[]},{id:44,count:1,tasks:[{id:148,title:"Later",position:10}]}]),
  });
  assert.deepEqual((await api.snapshot(config)).groups[0]!.tasks.map(t=>t.id),[148]);
});
test("Kanban и выбранные колонки могут находиться на следующих страницах", async () => {
  const {api} = fixture({
    [viewsPath+1]:paginated([{id:51,title:"List",view_kind:"list"}],2,2),
    [viewsPath+2]:paginated([{id:52,title:"Board",view_kind:"kanban"}],2,2),
    [bucketsPath+1]:paginated([{id:43,title:"To-Do"}],3,3),
    [bucketsPath+2]:paginated([{id:44,title:"Doing"}],3,3),
    [bucketsPath+3]:paginated([{id:45,title:"Review"}],3,3),
  });
  const s = await api.snapshot(config);
  assert.deepEqual(s.groups.map(g=>g.title),["Doing","Review"]);
  assert.deepEqual(s.groups[0]!.tasks.map(t=>t.id),[147,148]);
});
test("полный список на первой странице не дублируется при завышенном total_pages", async () => {
  const {api} = fixture({[viewsPath+1]:paginated([
    {id:51,title:"List",view_kind:"list"},{id:52,title:"Board",view_kind:"kanban"}],2,2)});
  assert.deepEqual((await api.snapshot(config)).groups[0]!.tasks.map(t=>t.id),[147,148]);
});
test("повтор страниц проектов и задач не превращается в бесконечный цикл", async () => {
  const repeated = grouped([{id:44,count:2,tasks:[{id:148,title:"Task"}]}]);
  await assert.rejects(fixture({[tasksPath+1]:repeated,[tasksPath+2]:repeated}).api.snapshot(config));
  const projects = paginated([project],2,3);
  await assert.rejects(fixture({[projectsPath+1]:projects,[projectsPath+2]:projects}).api.projects());
});
test("невалидный envelope и пагинация не дают успешный пустой список", async () => {
  await assert.rejects(fixture({[tasksPath+1]:{data:{error:"bad"}}}).api.snapshot(config));
  await assert.rejects(fixture({[projectsPath+1]:{data:{items:[],total:1,total_pages:"bad"}}}).api.projects());
  await assert.rejects(fixture({[projectsPath+1]:paginated([],1,1)}).api.projects());
});

test("English diagnostics retain project codes and original column names", async () => {
  setLanguage("en");
  try {
    await assert.rejects(fixture().api.snapshot({...config,project:"MISSING"}), /Project MISSING.*token permissions/);
    const result = await fixture().api.snapshot({...config,columns:["Обзор"]});
    assert.deepEqual(result.warnings, ["Column “Обзор” is missing."]);
  } finally { setLanguage("ru"); }
});
