import {
  App, MarkdownRenderChild, Notice, Platform, Plugin, PluginSettingTab, Setting, getLanguage, moment, parseYaml, requestUrl,
} from "obsidian";
import { setLanguage, text } from "./i18n";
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
    setLanguage(getLanguage?.() ?? moment.locale());
    this.settings = normalizeSettings(await this.loadData());
    this.addSettingTab(new VikunjaSettingsTab(this.app, this));
    this.registerMarkdownCodeBlockProcessor("vikunja", (source, el, ctx) => {
      try {
        const config = parseBlock(parseYaml(source));
        ctx.addChild(new TaskBlock(el, this, config));
      } catch (error) {
        el.classList.add("vikunja-connect", "vkc-warning");
        el.setAttribute("role", "alert");
        el.textContent = error instanceof UserError ? error.message : text("Invalid YAML in the vikunja block.", "Некорректный YAML в блоке vikunja.");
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
      .setName(text("Connection source", "Источник подключения"))
      .setDesc(Platform.isMobileApp
        ? text("On Android, enter the connection details manually. Files on your computer are not available.", "На Android подключение задаётся вручную. Внешний файл с компьютера недоступен.")
        : text("Only the selected source is used. Connection details cannot be set in notes.", "Используется только выбранный источник. Данные подключения не задаются в заметках."))
      .addDropdown((dropdown) => {
        dropdown.addOption("manual", text("Manual", "Вручную"));
        if (!Platform.isMobileApp) dropdown.addOption("file", text("From file", "Из файла"));
        dropdown.setValue(this.draft.credentialMode).onChange((value) => {
          this.draft.credentialMode = value === "file" ? "file" : "manual";
          this.display();
        });
      });
    if (this.draft.credentialMode === "file") {
      new Setting(containerEl)
        .setName(text("Connection file", "Файл подключения"))
        .setDesc(text("Enter an absolute path or a path starting with ~/. The file must contain VIKUNJA_URL= and VIKUNJA_TOKEN=. It is not executed.", "Абсолютный путь или ~/. В файле нужны VIKUNJA_URL= и VIKUNJA_TOKEN=. Файл не выполняется."))
        .addText((text) => text.setPlaceholder("~/.config/vikunja-agent/credentials.env")
          .setValue(this.draft.credentialPath).onChange((value) => { this.draft.credentialPath = value; }));
    } else {
      new Setting(containerEl).setName(text("Server URL", "Адрес сервера"))
        .setDesc(text("Use the final server URL without /api/v2. Use HTTPS for a remote server.", "Конечный адрес сервера без /api/v2. Используй HTTPS для удалённого сервера."))
        .addText((text) => text.setPlaceholder("https://tasks.example.com")
          .setValue(this.draft.serverUrl).onChange((value) => { this.draft.serverUrl = value; }));
      new Setting(containerEl).setName(text("API token", "API-токен"))
        .setDesc(Platform.isMobileApp
          ? text("The token needs read access to projects, views, columns, and tasks. Enter it manually. It is stored as plain text in the mobile configuration’s data.json, which may be synced.", "Нужны права чтения проектов, представлений, колонок и задач. Токен хранится открытым текстом в data.json мобильной конфигурации и может синхронизироваться с ней. Введи его вручную.")
          : text("The token needs read access to projects, views, columns, and tasks. A manual token is stored as plain text in the plugin’s data.json. To keep it outside the vault, use a file.", "Нужны права чтения проектов, представлений, колонок и задач. Ручной токен хранится открытым текстом в data.json плагина. Для хранения вне vault выбери файл."))
        .addText((text) => {
          text.inputEl.type = "password";
          text.inputEl.autocomplete = "off";
          text.setValue(this.draft.apiToken).onChange((value) => { this.draft.apiToken = value; });
        });
    }
    new Setting(containerEl).setName(text("Refresh interval (seconds)", "Интервал обновления, секунды"))
      .setDesc(text("Default: 60. Range: 15–86400. Hidden blocks are not polled.", "По умолчанию 60. Допустимо от 15 до 86400. Фоновые скрытые блоки не опрашиваются."))
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "15";
        text.inputEl.max = "86400";
        text.setValue(String(this.draft.refreshSeconds))
          .onChange((value) => { this.draft.refreshSeconds = Number(value); });
      });
    new Setting(containerEl).setName(text("Apply settings", "Применить настройки"))
      .setDesc(Platform.isMobileApp
        ? text("Test the connection without saving. Save writes the connection details to the mobile configuration.", "Проверка использует поля выше без сохранения. «Сохранить» записывает подключение в мобильную конфигурацию.")
        : text("Test the connection without saving. In file mode, saving removes the manual URL and token from data.json.", "Проверка подключения использует поля выше без сохранения. В файловом режиме ручной URL и токен при сохранении удаляются из data.json."))
      .addButton((button) => button.setButtonText(text("Test connection", "Проверить подключение")).onClick(async () => {
        button.setDisabled(true);
        try {
          const credentials = await readCredentials(this.draft, Platform.isMobileApp);
          const transport = Platform.isMobileApp
            ? createMobileTransport(credentials, requestUrl) : createTransport(credentials);
          const projects = await new VikunjaApi(transport, credentials).projects();
          new Notice(text("Connected. Accessible projects: ", "Подключение работает. Доступно проектов: ") + projects.length);
        } catch (error) {
          new Notice(error instanceof UserError ? error.message : text("Could not test the connection.", "Не удалось проверить подключение."));
        } finally { button.setDisabled(false); }
      }))
      .addButton((button) => button.setButtonText(text("Save", "Сохранить")).setCta().onClick(async () => {
        if (!Number.isInteger(this.draft.refreshSeconds) ||
            this.draft.refreshSeconds < 15 || this.draft.refreshSeconds > 86400) {
          new Notice(text("The interval must be a whole number between 15 and 86400 seconds.", "Интервал должен быть целым числом от 15 до 86400 секунд."));
          return;
        }
        button.setDisabled(true);
        try {
          await this.plugin.applySettings(this.draft);
          this.draft = { ...this.plugin.settings };
          new Notice(text("Vikunja Connect settings saved.", "Настройки Vikunja Connect сохранены."));
          this.display();
        } catch { new Notice(text("Could not save Vikunja Connect settings.", "Не удалось сохранить настройки Vikunja Connect.")); }
        finally { button.setDisabled(false); }
      }));
  }
}
