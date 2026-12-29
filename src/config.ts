import { text } from "./i18n";
export interface Settings {
  credentialMode: "manual" | "file";
  serverUrl: string;
  apiToken: string;
  credentialPath: string;
  refreshSeconds: number;
}
export interface BlockConfig {
  project: string;
  columns: string[];
}
export interface PanelConfig {
  projects: string[];
  columns: string[];
}
export const DEFAULT_SETTINGS: Settings = {
  credentialMode: "manual",
  serverUrl: "",
  apiToken: "",
  credentialPath: "",
  refreshSeconds: 60,
};
export class UserError extends Error {}

export function normalizeSettings(input: Partial<Settings> | null): Settings {
  return {
    credentialMode: input?.credentialMode === "file" ? "file" : "manual",
    serverUrl: typeof input?.serverUrl === "string" ? input.serverUrl : "",
    apiToken: typeof input?.apiToken === "string" ? input.apiToken : "",
    credentialPath: typeof input?.credentialPath === "string" ? input.credentialPath : "",
    refreshSeconds: typeof input?.refreshSeconds === "number" &&
      Number.isFinite(input.refreshSeconds) && input.refreshSeconds >= 15 &&
      input.refreshSeconds <= 86400 ? input.refreshSeconds : 60,
  };
}

export function parseBlock(value: unknown): PanelConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new UserError(text("Specify a project: project: DEMO", "Укажите проект: project: DEMO"));
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !["project", "columns"].includes(key))) {
    throw new UserError(text("Only project and columns are allowed in this block. Configure the connection in the plugin settings.", "В блоке разрешены только project и columns. Подключение задаётся в настройках плагина."));
  }
  const values = Array.isArray(record.project) ? record.project : [record.project];
  if (values.length === 0 || values.some((code) =>
    typeof code !== "string" || !/^[a-z0-9]+$/i.test(code.trim()))) {
    throw new UserError(text("project must contain a project code or a nonempty list of codes, such as [DEMO, TEAM], not numeric IDs.", "project должен содержать код проекта или непустой список кодов, например [DEMO, TEAM], а не числовые ID."));
  }
  const projects = (values as string[]).map((code) => code.trim().toUpperCase());
  if (new Set(projects).size !== projects.length) {
    throw new UserError(text("Project codes in project must be unique.", "Коды в project не должны повторяться."));
  }
  const columns = record.columns === undefined ? ["Doing", "Review", "To-Do"] : record.columns;
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 100 ||
      columns.some((column) => typeof column !== "string" || !column.trim())) {
    throw new UserError(text("columns must be a nonempty YAML list, such as [Doing, Review].", "columns должен быть непустым YAML-списком: [Doing, Review]."));
  }
  const names = (columns as string[]).map((column) => column.trim());
  if (new Set(names).size !== names.length) {
    throw new UserError(text("Column names in columns must be unique.", "Названия в columns не должны повторяться."));
  }
  return { projects, columns: names };
}
