import { text } from "./i18n";
import { BlockConfig, Settings, UserError } from "./config";
import { Credentials, readCredentials } from "./credentials";
import { Snapshot, VikunjaApi } from "./api";
import { createTransport } from "./transport";

export interface ViewState { snapshot?: Snapshot; error?: string }
export type ApiFactory = (credentials: Credentials) => Pick<VikunjaApi, "snapshot">;
export class TaskService {
  private cache = new Map<string, Snapshot>();
  private errors = new Map<string, string>();
  private pending = new Map<string, Promise<ViewState>>();
  private credentials?: Credentials;
  private generation = 0;
  constructor(
    private settings: () => Settings,
    private read: (settings: Settings) => Promise<Credentials> = readCredentials,
    private factory: ApiFactory = (credentials) => new VikunjaApi(createTransport(credentials), credentials),
  ) {}
  clear(): void {
    this.generation++;
    this.cache.clear();
    this.errors.clear();
    this.pending.clear();
    this.credentials = undefined;
  }
  async load(config: BlockConfig, force = false): Promise<ViewState> {
    const key = JSON.stringify(config);
    const existing = this.pending.get(key);
    if (existing) return existing;
    const generation = this.generation;
    const job = this.fetch(config, key, generation, force);
    this.pending.set(key, job);
    try { return await job; }
    finally { if (this.pending.get(key) === job) this.pending.delete(key); }
  }
  private async fetch(config: BlockConfig, key: string, generation: number, force: boolean): Promise<ViewState> {
    try {
      const credentials = await this.read(this.settings());
      if (generation !== this.generation) return {};
      if (this.credentials && (credentials.baseUrl !== this.credentials.baseUrl || credentials.token !== this.credentials.token)) {
        this.cache.clear();
        this.errors.clear();
      }
      this.credentials = credentials;
      const cached = this.cache.get(key);
      if (!force && cached && Date.now() - cached.updatedAt < this.settings().refreshSeconds * 1000) {
        return { snapshot: cached, error: this.errors.get(key) };
      }
      const snapshot = await this.factory(credentials).snapshot(config);
      if (generation !== this.generation ||
          credentials.baseUrl !== this.credentials?.baseUrl || credentials.token !== this.credentials?.token) return {};
      this.cache.set(key, snapshot);
      this.errors.delete(key);
      return { snapshot };
    } catch (error) {
      if (generation !== this.generation) return {};
      const message = error instanceof UserError ? error.message : text("Could not load tasks from Vikunja.", "Не удалось загрузить задачи Vikunja.");
      this.errors.set(key, message);
      return {
        snapshot: this.cache.get(key),
        error: message,
      };
    }
  }
}
