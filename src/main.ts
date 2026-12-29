import {
  App, MarkdownRenderChild, Notice, Platform, Plugin, PluginSettingTab, Setting, parseYaml, requestUrl,
} from "obsidian";
import { BlockConfig, PanelConfig, DEFAULT_SETTINGS, Settings, UserError, normalizeSettings, parseBlock } from "./config";
import { TaskService, ViewState } from "./service";
import { BlockUiState, renderBlock } from "./render";
import { readCredentials } from "./credentials";
import { VikunjaApi } from "./api";
import { createMobileTransport, createTransport } from "./transport";

export default class VikunjaConnect extends Plugin {
  settings: Settings = { ...DEFAULT_SETTINGS };
  service = new TaskService(
    () => this.settings,
    (settings) => readCredentials(settings, Platform.isMobileApp),
    (credentials) => new VikunjaApi(Platform.isMobileApp
      ? createMobileTransport(credentials, requestUrl) : createTransport(credentials), credentials),
  );
  blocks = new Set<TaskBlock>();

  async onload(): Promise<void> {
    this.settings = normalizeSettings(await this.loadData());
    this.addSettingTab(new VikunjaSettingsTab(this.app, this));
    this.registerMarkdownCodeBlockProcessor("vikunja", (source, el, ctx) => {
      try {
        const config = parseBlock(parseYaml(source));
        ctx.addChild(new TaskBlock(el, this, config));
      } catch (error) {
        el.classList.add("vikunja-connect", "vkc-warning");
        el.setAttribute("role", "alert");
        el.textContent = error instanceof UserError ? error.message : "Некорректный YAML в блоке vikunja.";
      }
    });
  }

  async applySettings(settings: Settings): Promise<void> {
    const normalized = normalizeSettings(settings);
    if (normalized.credentialMode === "file") {
      normalized.serverUrl = "";
      normalized.apiToken = "";
    }
    await this.saveData(normalized);
    this.settings = normalized;
    this.service.clear();
    for (const block of this.blocks) block.configure();
  }

  onunload(): void {
    for (const block of [...this.blocks]) block.unload();
    this.service.clear();
  }
}

class TaskBlock extends MarkdownRenderChild {
  private projects: { config: BlockConfig; state: ViewState; ui: BlockUiState }[];
  private active = 0;
  private busy = false;
  private alive = false;
  private revision = 0;
  private interval?: number;

  constructor(el: HTMLElement, private plugin: VikunjaConnect, config: PanelConfig) {
    super(el);
    this.projects = config.projects.map((project) => ({
      config: { project, columns: config.columns },
      state: {},
      ui: { expandedGroups: new Set<number>() },
    }));
  }
  onload(): void {
    this.alive = true;
    this.plugin.blocks.add(this);
    this.configure();
  }
  configure(): void {
    this.revision++;
    for (const project of this.projects) project.state = {};
    this.busy = false;
    if (this.interval !== undefined) window.clearInterval(this.interval);
    this.interval = window.setInterval(() => {
      if (!this.containerEl.ownerDocument.hidden && this.containerEl.isShown()) void this.refresh(true);
    }, this.plugin.settings.refreshSeconds * 1000);
    void this.refresh();
  }
  onunload(): void {
    this.alive = false;
    this.revision++;
    if (this.interval !== undefined) window.clearInterval(this.interval);
    this.plugin.blocks.delete(this);
  }
  private draw(): void {
    const project = this.projects[this.active]!;
    renderBlock(this.containerEl, project.config.project, project.state, this.busy,
      () => { void this.refresh(true); }, project.ui,
      this.projects.length > 1 ? {
        projects: this.projects.map((entry) => ({
          code: entry.config.project, title: entry.state.snapshot?.project.title,
        })),
        select: (code) => {
          const index = this.projects.findIndex((entry) => entry.config.project === code);
          if (index < 0 || index === this.active) return;
          this.active = index;
          this.draw();
        },
      } : undefined);
  }
  private async refresh(force = false): Promise<void> {
    if (!this.alive || this.busy) return;
    const revision = this.revision;
    this.busy = true;
    this.draw();
    await Promise.all(this.projects.map(async (project, index) => {
      const state = await this.plugin.service.load(project.config, force);
      if (!this.alive || revision !== this.revision) return;
      project.state = state;
      if (index === this.active) this.draw();
    }));
    if (!this.alive || revision !== this.revision) return;
    this.busy = false;
    this.draw();
  }
}

class VikunjaSettingsTab extends PluginSettingTab {
  private draft: Settings;
  constructor(app: App, private plugin: VikunjaConnect) {
    super(app, plugin);
    this.draft = { ...plugin.settings };
    if (Platform.isMobileApp) this.draft.credentialMode = "manual";
  }
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("Vikunja Connect").setHeading();
    new Setting(containerEl)
      .setName("Источник подключения")
      .setDesc(Platform.isMobileApp
        ? "На Android подключение задаётся вручную. Внешний файл с компьютера недоступен."
        : "Используется только выбранный источник. Данные подключения не задаются в заметках.")
      .addDropdown((dropdown) => {
        dropdown.addOption("manual", "Вручную");
        if (!Platform.isMobileApp) dropdown.addOption("file", "Из файла");
        dropdown.setValue(this.draft.credentialMode).onChange((value) => {
          this.draft.credentialMode = value === "file" ? "file" : "manual";
          this.display();
        });
      });
    if (this.draft.credentialMode === "file") {
      new Setting(containerEl)
        .setName("Файл подключения")
        .setDesc("Абсолютный путь или ~/. В файле нужны VIKUNJA_URL= и VIKUNJA_TOKEN=. Файл не выполняется.")
        .addText((text) => text.setPlaceholder("~/.config/vikunja-agent/credentials.env")
          .setValue(this.draft.credentialPath).onChange((value) => { this.draft.credentialPath = value; }));
    } else {
      new Setting(containerEl).setName("Адрес сервера")
        .setDesc("Конечный адрес сервера без /api/v2. Используй HTTPS для удалённого сервера.")
        .addText((text) => text.setPlaceholder("https://tasks.example.com")
          .setValue(this.draft.serverUrl).onChange((value) => { this.draft.serverUrl = value; }));
      new Setting(containerEl).setName("API-токен")
        .setDesc(Platform.isMobileApp
          ? "Нужны права чтения проектов, представлений, колонок и задач. Токен хранится открытым текстом в data.json мобильной конфигурации и может синхронизироваться с ней. Введи его вручную."
          : "Нужны права чтения проектов, представлений, колонок и задач. Ручной токен хранится открытым текстом в data.json плагина. Для хранения вне vault выбери файл.")
        .addText((text) => {
          text.inputEl.type = "password";
          text.inputEl.autocomplete = "off";
          text.setValue(this.draft.apiToken).onChange((value) => { this.draft.apiToken = value; });
        });
    }
    new Setting(containerEl).setName("Интервал обновления, секунды")
      .setDesc("По умолчанию 60. Допустимо от 15 до 86400. Фоновые скрытые блоки не опрашиваются.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "15";
        text.inputEl.max = "86400";
        text.setValue(String(this.draft.refreshSeconds))
          .onChange((value) => { this.draft.refreshSeconds = Number(value); });
      });
    new Setting(containerEl).setName("Применить настройки")
      .setDesc(Platform.isMobileApp
        ? "Проверка использует поля выше без сохранения. «Сохранить» записывает подключение в мобильную конфигурацию."
        : "Проверка подключения использует поля выше без сохранения. В файловом режиме ручной URL и токен при сохранении удаляются из data.json.")
      .addButton((button) => button.setButtonText("Проверить подключение").onClick(async () => {
        button.setDisabled(true);
        try {
          const credentials = await readCredentials(this.draft, Platform.isMobileApp);
          const transport = Platform.isMobileApp
            ? createMobileTransport(credentials, requestUrl) : createTransport(credentials);
          const projects = await new VikunjaApi(transport, credentials).projects();
          new Notice("Подключение работает. Доступно проектов: " + projects.length);
        } catch (error) {
          new Notice(error instanceof UserError ? error.message : "Не удалось проверить подключение.");
        } finally { button.setDisabled(false); }
      }))
      .addButton((button) => button.setButtonText("Сохранить").setCta().onClick(async () => {
        if (!Number.isInteger(this.draft.refreshSeconds) ||
            this.draft.refreshSeconds < 15 || this.draft.refreshSeconds > 86400) {
          new Notice("Интервал должен быть целым числом от 15 до 86400 секунд.");
          return;
        }
        button.setDisabled(true);
        try {
          await this.plugin.applySettings(this.draft);
          this.draft = { ...this.plugin.settings };
          new Notice("Настройки Vikunja Connect сохранены.");
          this.display();
        } catch { new Notice("Не удалось сохранить настройки Vikunja Connect."); }
        finally { button.setDisabled(false); }
      }));
  }
}
