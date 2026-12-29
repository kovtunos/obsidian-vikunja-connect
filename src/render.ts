import { ViewState } from "./service";
import { Group } from "./api";
import { text, uiLanguage } from "./i18n";

export interface BlockUiState {
  expandedGroups: Set<number>;
}

export interface ProjectTabs {
  projects: { code: string; title?: string }[];
  select: (code: string) => void;
}

interface TabState {
  list: HTMLElement;
  panel: HTMLElement;
  buttons: Map<string, HTMLButtonElement>;
  options: ProjectTabs;
  activeCode?: string;
  id: string;
  nextTabId: number;
}

const tabStates = new WeakMap<HTMLElement, TabState>();
let nextBlockId = 0;

function revealTab(list: HTMLElement, button: HTMLButtonElement): void {
  const left = button.offsetLeft;
  const right = left + button.offsetWidth;
  if (left < list.scrollLeft) list.scrollLeft = left;
  else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
}

function renderTabs(root: HTMLElement, projectCode: string, options: ProjectTabs): HTMLElement {
  let tabs = tabStates.get(root);
  if (!tabs || tabs.list.parentElement !== root) {
    root.replaceChildren();
    const id = "vkc-block-" + ++nextBlockId;
    const list = element(root, "div", "vkc-tabs");
    list.setAttribute("role", "tablist");
    const panel = element(root, "div", "vkc-panel");
    panel.id = id + "-panel";
    panel.setAttribute("role", "tabpanel");
    panel.tabIndex = 0;
    tabs = { list, panel, buttons: new Map(), options, id, nextTabId: 0 };
    tabStates.set(root, tabs);
  }
  tabs.list.setAttribute("aria-label", text("Projects", "Проекты"));
  tabs.options = options;
  const current = tabs;
  const codes = new Set(options.projects.map(project => project.code));
  for (const [code, button] of tabs.buttons) {
    if (!codes.has(code)) {
      button.remove();
      tabs.buttons.delete(code);
    }
  }
  options.projects.forEach((project, index) => {
    let button = current.buttons.get(project.code);
    if (!button) {
      button = element(current.list, "button", "vkc-tab", project.code);
      button.type = "button";
      button.id = current.id + "-tab-" + ++current.nextTabId;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", current.panel.id);
      const tab = button;
      button.addEventListener("click", () => current.options.select(project.code));
      button.addEventListener("keydown", event => {
        const projects = current.options.projects;
        const position = projects.findIndex(item => item.code === project.code);
        let next: number;
        switch (event.key) {
          case "ArrowLeft": next = (position + projects.length - 1) % projects.length; break;
          case "ArrowRight": next = (position + 1) % projects.length; break;
          case "Home": next = 0; break;
          case "End": next = projects.length - 1; break;
          default: return;
        }
        event.preventDefault();
        const code = projects[next]!.code;
        const target = current.buttons.get(code)!;
        target.focus({ preventScroll: true });
        revealTab(current.list, target);
        current.options.select(code);
      });
      button.addEventListener("focus", () => revealTab(current.list, tab));
      current.buttons.set(project.code, button);
    }
    if (current.list.children[index] !== button) {
      current.list.insertBefore(button, current.list.children[index] ?? null);
    }
    button.title = project.title || project.code;
    const selected = project.code === projectCode;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected) current.panel.setAttribute("aria-labelledby", button.id);
  });
  if (tabs.activeCode !== projectCode) {
    const selected = tabs.buttons.get(projectCode);
    if (selected) revealTab(tabs.list, selected);
    tabs.activeCode = projectCode;
  }
  tabs.panel.replaceChildren();
  return tabs.panel;
}
function element<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement, tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const el = parent.ownerDocument.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  parent.append(el);
  return el;
}
export function dueDateInfo(value: string, now = new Date()): { label: string; overdue: boolean } {
  const date = new Date(value);
  const format = (d: Date) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
  return { label: date.toLocaleDateString(uiLanguage()), overdue: format(date) < format(now) };
}
export function renderBlock(
  root: HTMLElement, projectCode: string, state: ViewState, busy: boolean, refresh: () => void,
  ui: BlockUiState = { expandedGroups: new Set() },
  tabs?: ProjectTabs,
): void {
  const hasTabs = !!tabs && tabs.projects.length > 1;
  root.classList.add("vikunja-connect");
  root.setAttribute("aria-busy", String(busy));
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", hasTabs ? text("Project tasks", "Задачи проектов")
    : text("Tasks for project ", "Задачи проекта ") + projectCode);
  let content = root;
  if (hasTabs) content = renderTabs(root, projectCode, tabs);
  else {
    root.replaceChildren();
    tabStates.delete(root);
  }
  renderContent(content, projectCode, state, busy, refresh, ui, hasTabs);
}

function renderContent(
  root: HTMLElement, projectCode: string, state: ViewState, busy: boolean, refresh: () => void,
  ui: BlockUiState, allProjects: boolean,
): void {
  const status = element(root, "div", "vkc-status");
  status.setAttribute("role", "status");
  if (state.error) {
    status.classList.add("vkc-warning");
    status.textContent = (state.snapshot ? text("Data is out of date. ", "Данные устарели. ") : "") + state.error;
  } else if (!state.snapshot) {
    status.textContent = busy ? text("Loading tasks…", "Загрузка задач…")
      : text("No data. Select Refresh.", "Нет данных. Нажми «Обновить».");
  }
  if (!state.snapshot) {
    renderFooter(root, projectCode, state, busy, refresh, allProjects);
    return;
  }
  const snapshot = state.snapshot;
  for (const warning of snapshot.warnings) element(root, "div", "vkc-warning", warning);
  for (const group of snapshot.groups) {
    const section = element(root, "section", "vkc-group");
    const heading = element(section, "div", "vkc-group-heading");
    element(heading, "h4", "vkc-group-title", group.title + " · " + group.tasks.length);
    if (group.title === "To-Do") {
      section.classList.add("is-collapsible");
      const toggle = element(heading, "button", "vkc-toggle");
      toggle.type = "button";
      const body = element(section, "div", "vkc-group-body");
      const update = () => {
        const expanded = ui.expandedGroups.has(group.id);
        body.hidden = !expanded;
        section.classList.toggle("is-expanded", expanded);
        const action = expanded ? text("Collapse", "Свернуть") : text("Expand", "Развернуть");
        toggle.textContent = action;
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.setAttribute("aria-label", action + text(" To-Do tasks", " задачи To-Do"));
        if (expanded && !body.hasChildNodes()) renderTasks(body, group, snapshot.baseUrl);
      };
      toggle.addEventListener("click", () => {
        if (ui.expandedGroups.has(group.id)) ui.expandedGroups.delete(group.id);
        else ui.expandedGroups.add(group.id);
        update();
      });
      update();
    } else renderTasks(section, group, snapshot.baseUrl);
  }
  renderFooter(root, projectCode, state, busy, refresh, allProjects);
}

function renderTasks(root: HTMLElement, group: Group, baseUrl: string): void {
  if (!group.tasks.length) {
    element(root, "p", "vkc-empty", text("No tasks", "Нет задач"));
    return;
  }
  const list = element(root, "ul", "vkc-tasks");
  for (const task of group.tasks) {
    const item = element(list, "li", "vkc-task");
    const link = element(item, "a", "vkc-task-link");
    link.href = baseUrl + "/tasks/" + task.id;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.classList.add("external-link");
    element(link, "span", "vkc-task-code", task.identifier);
    element(link, "span", "vkc-task-title", task.title);
    if (task.dueDate) {
      const info = dueDateInfo(task.dueDate);
      const due = element(item, "time", "vkc-due" + (info.overdue ? " is-overdue" : ""), info.label);
      due.dateTime = task.dueDate;
      due.title = (info.overdue ? text("Overdue: ", "Просрочено: ") : text("Due: ", "Срок: ")) + info.label;
      due.setAttribute("aria-label", due.title);
    }
  }
}
function renderFooter(
  root: HTMLElement, projectCode: string, state: ViewState, busy: boolean, refresh: () => void,
  allProjects = false,
): void {
  const footer = element(root, "div", "vkc-footer");
  if (state.snapshot) {
    const updated = element(footer, "div", "vkc-updated");
    const time = element(updated, "time");
    const timestamp = new Date(state.snapshot.updatedAt);
    time.dateTime = timestamp.toISOString();
    time.textContent = text("Updated: ", "Обновлено: ") + timestamp.toLocaleString(uiLanguage());
  }
  const button = element(footer, "button", "vkc-refresh",
    busy ? text("Refreshing…", "Обновляется…") : text("Refresh", "Обновить"));
  button.type = "button";
  button.disabled = busy;
  button.setAttribute("aria-label", allProjects ? text("Refresh tasks for all projects", "Обновить задачи всех проектов")
    : text("Refresh tasks for project ", "Обновить задачи проекта ") + projectCode);
  button.addEventListener("click", refresh);
}
