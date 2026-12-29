import { text } from "./i18n";
import { BlockConfig, UserError } from "./config";
import { Credentials } from "./credentials";
import { Transport } from "./transport";

type RecordValue = Record<string, unknown>;
export interface Project { id: number; title: string; identifier: string }
interface View { id: number; title: string; view_kind: string }
export interface Task {
  id: number;
  title: string;
  identifier: string;
  dueDate?: string;
  position: number;
}
export interface Group { id: number; title: string; tasks: Task[] }
export interface Snapshot {
  project: Project;
  groups: Group[];
  warnings: string[];
  baseUrl: string;
  updatedAt: number;
}
function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new UserError(text("Unexpected response format from Vikunja.", "Неожиданный формат ответа Vikunja."));
  }
  return value as RecordValue;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new UserError(text("Expected a list from Vikunja.", "Vikunja должна вернуть список."));
  return value;
}
function id(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new UserError(text("Invalid ID in the Vikunja response.", "Некорректный ID в ответе Vikunja."));
  }
  return value;
}
function title(value: unknown): string {
  if (typeof value !== "string") throw new UserError(text("Missing title in the Vikunja response.", "Нет названия в ответе Vikunja."));
  return value;
}

export class VikunjaApi {
  constructor(private get: Transport, private credentials: Credentials, private pageSize = 100) {}

  private async list(path: string): Promise<RecordValue[]> {
    const rows = new Map<number, RecordValue>();
    for (let page = 1; page <= 1000; page++) {
      const response = record((await this.get(path + "?per_page=" + this.pageSize + "&page=" + page)).data);
      const totalPages = response.total_pages;
      const total = response.total;
      if (typeof totalPages !== "number" || !Number.isSafeInteger(totalPages) || totalPages < 0 || totalPages > 1000 ||
          typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) {
        throw new UserError(text("Invalid pagination in the Vikunja response.", "Некорректная пагинация в ответе Vikunja."));
      }
      const before = rows.size;
      for (const value of response.items === null ? [] : array(response.items)) {
        const row = record(value);
        rows.set(id(row.id), row);
      }
      // Some v2 lists return every item even when per_page is smaller than total.
      if (rows.size >= total) return [...rows.values()];
      if (page >= totalPages || rows.size === before) {
        throw new UserError(text("Could not load all pages of the Vikunja list.", "Не удалось загрузить все страницы списка Vikunja."));
      }
    }
    throw new UserError(text("Too many pages in the Vikunja response.", "Слишком много страниц Vikunja."));
  }

  async projects(): Promise<Project[]> {
    return (await this.list("/api/v2/projects")).map((row) => ({
      id: id(row.id), title: title(row.title), identifier: typeof row.identifier === "string" ? row.identifier : "",
    }));
  }

  async snapshot(config: BlockConfig): Promise<Snapshot> {
    const projects = await this.projects();
    const matches = projects.filter((project) => project.identifier.toUpperCase() === config.project);
    if (matches.length !== 1) {
      throw new UserError(matches.length ? text("The project code is ambiguous.", "Код проекта неоднозначен.") :
        text(`Project ${config.project} was not found among accessible projects. Check the code and token permissions.`,
          `Проект ${config.project} не найден среди доступных. Проверь код и права токена.`));
    }
    const project = matches[0]!;
    const views: View[] = (await this.list("/api/v2/projects/" + project.id + "/views")).map((row) => {
      return { id: id(row.id), title: title(row.title), view_kind: title(row.view_kind) };
    });
    const boards = views.filter((view) => view.view_kind === "kanban");
    if (!boards.length) throw new UserError(text("This project has no Kanban board. Create one in Vikunja.", "У проекта нет Kanban-доски. Создай её в Vikunja."));
    if (boards.length !== 1) {
      const names = boards.map((board) => board.title + " (ID " + board.id + ")").join(", ");
      throw new UserError(text(
        `This project has multiple Kanban boards: ${names}. Automatic selection is not possible, and explicit board selection is not yet supported.`,
        `У проекта несколько Kanban-досок: ${names}. Автоматический выбор невозможен. Явный выбор доски пока не поддерживается.`));
    }
    const path = "/api/v2/projects/" + project.id + "/views/" + boards[0]!.id;
    const buckets = (await this.list(path + "/buckets")).map((row) => {
      return { id: id(row.id), title: title(row.title) };
    });
    const warnings: string[] = [];
    const groups: Group[] = [];
    for (const name of config.columns) {
      const matching = buckets.filter((bucket) => bucket.title === name);
      if (matching.length !== 1) {
        warnings.push(matching.length ? text(`Multiple columns are named “${name}”.`, `Несколько колонок с названием «${name}».`) :
          text(`Column “${name}” is missing.`, `Колонка «${name}» отсутствует.`));
      } else groups.push({ ...matching[0]!, tasks: [] });
    }
    if (groups.length) {
      const byId = new Map(groups.map((group) => [group.id, new Map<number, Task>()]));
      const allSeen = new Set<string>();
      for (let page = 1; page <= 1000; page++) {
        const response = record((await this.get(path + "/buckets/tasks?per_page=" + this.pageSize + "&page=" + page)).data);
        const rows = response.items === null ? [] : array(response.items);
        let expected = 0;
        let added = 0;
        for (const value of rows) {
          const bucket = record(value);
          const bucketId = id(bucket.id);
          if (typeof bucket.count !== "number" || !Number.isSafeInteger(bucket.count) || bucket.count < 0) {
            throw new UserError(text("Invalid task count in a Vikunja column.", "Некорректное число задач в колонке Vikunja."));
          }
          expected += bucket.count;
          const tasks = bucket.tasks == null ? [] : array(bucket.tasks);
          for (const value of tasks) {
            const row = record(value);
            const taskId = id(row.id);
            const key = bucketId + ":" + taskId;
            if (!allSeen.has(key)) added++;
            allSeen.add(key);
            const target = byId.get(bucketId);
            if (!target) continue;
            const dueDate = typeof row.due_date === "string" &&
              !row.due_date.startsWith("0001-") && Number.isFinite(Date.parse(row.due_date)) ? row.due_date : undefined;
            target.set(taskId, {
              id: taskId, title: title(row.title),
              identifier: typeof row.identifier === "string" && row.identifier ? row.identifier : "#" + taskId,
              dueDate,
              position: typeof row.position === "number" && Number.isFinite(row.position) ? row.position : 0,
            });
          }
        }
        if (allSeen.size >= expected) break;
        if (!added || page === 1000) throw new UserError(text("Could not load all pages of Vikunja tasks.", "Не удалось загрузить все страницы задач Vikunja."));
      }
      for (const group of groups) {
        group.tasks = [...byId.get(group.id)!.values()].sort((a, b) => a.position - b.position || a.id - b.id);
      }
    }
    return { project, groups, warnings, baseUrl: this.credentials.baseUrl, updatedAt: Date.now() };
  }
}
