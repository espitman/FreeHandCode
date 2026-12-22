"use strict";
const $ = (id) => document.getElementById(id);
const box = document.querySelector("textarea");
const icon = (name) => {
  const img = new Image();
  img.src = "icons/" + name + ".svg";
  img.alt = "";
  return img;
};
document
  .querySelectorAll("[data-icon]")
  .forEach((b) => b.prepend(icon(b.dataset.icon)));
let chats = [],
  current,
  running,
  recent = false,
  filtered = false,
  archivedView = false,
  deleting = null,
  pendingDeepLink = null,
  editingQueued = null,
  draggedQueueId = null,
  waitingExpanded = false,
  statusModel = "",
  statusEffort = "",
  gitState = {
    repo: "",
    branch: "",
    additions: 0,
    deletions: 0,
    untracked: 0,
    files: [],
    loading: false,
    error: "",
  },
  gitSeq = 0,
  diffSeq = 0;
const waiting = new Map();
const localPending = new Map();
const promotedSteers = new WeakMap();
let attachments = [];
const skillMenu = $("skill-menu");
const skillCache = new Map();
let skillItems = [],
  skillActive = 0,
  skillRange = null,
  skillSeq = 0;
let editingIndex = -1;
const picker = $("model");
let choices = [],
  modelsReady = false,
  defaultModel = localStorage.getItem("model") || "deepseek-v4.1-flash";
const effortPicker = $("effort");
function renderEffort() {
  const id = picker.value;
  const levels=choices.find((m) => m.id === id)?.efforts || [];
  const options=id==="auto"||levels.length>1?["auto",...levels]:levels;
  const saved = current?.efforts?.[id] || localStorage.getItem("effort:" + id);
  effortPicker.replaceChildren(
    ...options.map((value) => new Option(effortLabels[value], value)),
  );
  effortPicker.hidden = !options.length;
  effortPicker.disabled = options.length < 2;
  effortPicker.value =
    [saved, id==="auto"?"auto":"high", "on", options[0]].find((value) =>
      options.includes(value),
    ) || "";
}
function rememberEffort(chat) {
  if (!effortPicker.value) return;
  chat.efforts ??= {};
  chat.efforts[picker.value] = effortPicker.value;
}
effortPicker.onchange = () => {
  localStorage.setItem("effort:" + picker.value, effortPicker.value);
  if (current) {
    rememberEffort(current);
    save();
  }
  box.focus();
};
function renderPicker() {
  if (!choices.length) return;
  const id = current?.model || defaultModel;
  const groups = new Map();
  for (const model of choices.filter(m=>m.id!=="auto")) {
    const family = model.name.split(/[ -]/)[0];
    const label = model.training ? "Training enabled" : family;
    if (!groups.has(label)) {
      const group = document.createElement("optgroup");
      group.label = label;
      groups.set(label, group);
    }
    groups
      .get(label)
      .append(
        new Option(
          model.name + (model.training ? " · Training enabled" : ""),
          model.id,
        ),
      );
  }
  picker.replaceChildren(new Option("Auto","auto"),...groups.values());
  if (!choices.some((m) => m.id === id)) {
    const missing = new Option(id + " · Unavailable", id);
    missing.disabled = true;
    picker.prepend(missing);
  }
  picker.value = id;
  picker.disabled = false;
  renderEffort();
}
picker.onchange = () => {
  const choice = choices.find((m) => m.id === picker.value);
  if (
    !choice ||
    (choice.training &&
      !confirm(
        "This model may use your prompts and code for training. Continue?",
      ))
  )
    return renderPicker();
  if (current) {
    current.model = choice.id;
    save();
  }
  if (!choice.training || !current) {
    defaultModel = choice.id;
    if (!choice.training) localStorage.setItem("model", choice.id);
  }
  renderEffort();
  box.focus();
};
api
  .models()
  .then(({ models, cached }) => {
    const levels=["low","medium","high","xhigh","max"].filter(v=>models.some(m=>!m.training&&m.efforts?.includes(v)))
    choices = [{id:"auto",name:"Auto",efforts:levels}, ...models];
    picker.title = cached
      ? "OpenCode Go · Offline list"
      : "OpenCode Go · Choose model";
    renderPicker();
  })
  .catch((e) => status(e.message))
  .finally(() => {
    modelsReady = true;
    resumeQueuedChats();
  });
const DRAFTS_KEY = "chat-drafts";
const PROJECT_SECTIONS_KEY = "project-sections";
let projectSections = [
  { id: "projects", name: "Projects", projects: [], collapsed: false },
];
let draggedProject = null;
let sectionDialogAction = null;
const drafts = new Map(),
  historyStack = [],
  closed = new Set();
let draftTimer = null;
let cursor = -1;
const effortLabels = {
  auto: "Auto",
  none: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  on: "On",
  off: "Off",
};
function status(text) {
  $("status").textContent = text;
}
function renderStatusModel() {
  const el = $("status-model");
  const active = running === current;
  const model = active ? statusModel : "";
  const effort = active ? statusEffort : "";
  el.textContent = [model, effort && effortLabels[effort] || effort]
    .filter(Boolean)
    .join(" · ");
  el.hidden = !model;
}
loadProjectSections();
let saveTimer = null;
function save() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  return api.save(chats).catch((e) => status(e.message));
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    save();
  }, 800);
}
function draftKey(chat) {
  return chat ? ensureChatId(chat) : "new";
}
function cleanDraftAttachments(list) {
  return cleanAttachments(list).map((a) => {
    if (a.kind !== "image") return a;
    const { src, ...rest } = a;
    return a.data ? rest : src ? { ...rest, src } : rest;
  });
}
function persistDrafts() {
  const build = (withImages) => {
    const out = {};
    for (const [key, d] of drafts) {
      const text = typeof d?.text === "string" ? d.text : "";
      const list = cleanDraftAttachments(d?.attachments || []).filter(
        (a) => withImages || a.kind !== "image",
      );
      if (text || list.length) out[key] = { text, attachments: list };
    }
    return JSON.stringify(out);
  };
  try {
    localStorage.setItem(DRAFTS_KEY, build(true));
  } catch {
    try {
      localStorage.setItem(DRAFTS_KEY, build(false));
    } catch {}
  }
}
function loadDrafts() {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFTS_KEY) || "{}");
    for (const [key, d] of Object.entries(raw || {})) {
      if (!key || key === "undefined" || !d || typeof d !== "object") continue;
      const text = typeof d.text === "string" ? d.text : "";
      const list = cleanDraftAttachments(
        Array.isArray(d.attachments) ? d.attachments : [],
      );
      if (text || list.length) drafts.set(key, { text, attachments: list });
    }
  } catch {}
}
function saveDraft(chat = current) {
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = null;
  }
  const key = draftKey(chat);
  if (!box.value && !attachments.length) drafts.delete(key);
  else
    drafts.set(key, {
      text: box.value,
      attachments: attachments.map((a) => ({ ...a })),
    });
  persistDrafts();
}
function scheduleDraftSave() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    saveDraft(current);
  }, 300);
}
function restoreDraft(chat) {
  closeSkills();
  const d = drafts.get(draftKey(chat));
  box.value = typeof d?.text === "string" ? d.text : "";
  attachments = (d?.attachments || []).map((a) => ({ ...a }));
  syncBoxDir();
  renderAttachments();
}
loadDrafts();
function select(chat, push = true) {
  suggestion.clear();
  saveDraft(current);
  if (push && chat !== current) historyStack.splice(++cursor, Infinity, chat);
  if (chat?.unread) {
    delete chat.unread;
    scheduleSave();
  }
  current = chat;
  editingIndex = -1;
  editingQueued = null;
  draggedQueueId = null;
  waitingExpanded = false;
  restoreDraft(chat);
  resize();
  draw();
  refreshChanges(chat);
  box.focus();
}
async function create(cwd) {
  try {
    cwd ||= await api.choose();
    if (!cwd) return;
    archivedView = false;
    $("archived").classList.remove("active");
    const chat = {
      id:
        globalThis.crypto?.randomUUID?.() ||
        Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      cwd,
      model: defaultModel,
      title: "New chat",
      messages: [],
    };
    if (choices.find((m) => m.id === chat.model)?.training)
      defaultModel = localStorage.getItem("model") || "deepseek-v4.1-flash";
    chats.unshift(chat);
    closed.delete(cwd);
    $("query").value = "";
    select(chat);
    await save();
  } catch (e) {
    status(e.message);
  }
}
function forgetHistory(chat) {
  const i = historyStack.indexOf(chat);
  if (i < 0) return;
  historyStack.splice(i, 1);
  if (cursor >= i) cursor = Math.max(-1, cursor - 1);
}
function clearCurrent(save = true) {
  if (save && current) saveDraft(current);
  current = undefined;
  restoreDraft(undefined);
  resize();
  draw();
  refreshChanges();
}
function nextChat() {
  return archivedView
    ? chats.find((c) => c.archived)
    : chats.find((c) => !c.archived);
}
function ensureChatId(chat) {
  if (!chat) return "";
  if (!chat.id)
    chat.id =
      (globalThis.crypto?.randomUUID?.() ||
        Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  return chat.id;
}
function chatLink(chat) {
  return "freehand://chat/" + encodeURIComponent(ensureChatId(chat));
}
async function copyChatLink(chat) {
  if (!chat) return;
  ensureChatId(chat);
  await save();
  try {
    await navigator.clipboard.writeText(chatLink(chat));
    status("Chat link copied");
  } catch (e) {
    status(e?.message || "Could not copy chat link");
  }
}
function openChatById(id) {
  if (!id) return;
  if (!chats.length) {
    pendingDeepLink = id;
    return;
  }
  const chat = chats.find((c) => c.id === id || c.session === id);
  if (!chat) return status("Chat link not found");
  pendingDeepLink = null;
  if (chat.archived) {
    archivedView = false;
    $("archived").classList.remove("active");
  }
  select(chat);
}
function askRename(chat) {
  if (!chat) return;
  if (document.body.classList.contains("compact")) $("expand").click();
  const findRow = () =>
    [...document.querySelectorAll("#projects .thread")].find(
      (row) => row._chat === chat,
    );
  let row = findRow();
  if (!row) {
    archivedView = !!chat.archived;
    $("archived").classList.toggle("active", archivedView);
    $("query").value = "";
    filtered = false;
    sidebar();
    row = findRow();
  }
  if (!row) return;
  const input = document.createElement("input");
  input.className = "row thread thread-rename";
  input.value = chat.title || "";
  input.maxLength = 120;
  input.dir = "auto";
  input.setAttribute("aria-label", "Rename chat");
  row.replaceWith(input);
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (commit && value && value !== (chat.title || "")) {
      chat.title = value;
      delete chat.awaitingTitle;
      save();
      status("Chat renamed");
    }
    sidebar();
    if (current === chat) $("title").textContent = chat.title || "New chat";
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (e) => e.stopPropagation());
  input.focus();
  input.select();
}
function setArchived(chat, value) {
  if (!chat) return;
  if (value) chat.archived = true;
  else delete chat.archived;
  if (value && current === chat) {
    const next = nextChat();
    if (next) select(next, false);
    else clearCurrent();
  } else draw();
  save();
}
function closeChatMenu() {
  const menu = $("chat-menu");
  menu.hidden = true;
  menu.replaceChildren();
}
function openChatMenu(chat, x, y) {
  const menu = $("chat-menu");
  menu.replaceChildren();
  const items = [
    {
      label: "Rename",
      icon: "square-pen",
      run: () => askRename(chat),
    },
    {
      label: "Copy chat link",
      icon: "link",
      run: () => copyChatLink(chat),
    },
    {
      label: chat.archived ? "Unarchive" : "Archive",
      icon: chat.archived ? "archive-restore" : "archive",
      run: () => setArchived(chat, !chat.archived),
    },
    {
      label: "Delete",
      icon: "trash",
      run: () => askDelete(chat),
      danger: true,
    },
  ];
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    if (item.danger) button.className = "danger";
    button.append(icon(item.icon));
    const label = document.createElement("span");
    label.textContent = item.label;
    button.append(label);
    button.onclick = () => {
      closeChatMenu();
      item.run();
    };
    menu.append(button);
  }
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(x, innerWidth - rect.width - 6)) + "px";
  menu.style.top = Math.max(6, Math.min(y, innerHeight - rect.height - 6)) + "px";
}
function askDelete(chat) {
  if (!chat) return;
  if (running === chat)
    return status("Stop the agent before deleting this chat");
  deleting = chat;
  $("delete-name").textContent = chat.title || "New chat";
  $("delete-dialog").showModal();
}
function deleteChat(chat) {
  if (!chat) return;
  if (running === chat)
    return status("Stop the agent before deleting this chat");
  drafts.delete(draftKey(chat));
  persistDrafts();
  waiting.delete(chat);
  forgetHistory(chat);
  chats = chats.filter((c) => c !== chat);
  if (current === chat) {
    current = undefined;
    const next = nextChat();
    if (next) select(next, false);
    else clearCurrent(false);
  } else draw();
  save();
  status("Chat deleted");
}
function row(title, img, fn, active = false, parent = $("projects")) {
  const b = document.createElement("button"),
    span = document.createElement("span");
  b.type = "button";
  b.className = "row" + (img ? "" : " thread") + (active ? " active" : "");
  if (img) b.append(icon(img));
  span.textContent = title;
  span.dir = "auto";
  b.append(span);
  b.onclick = fn;
  parent.append(b);
  return b;
}

function loadProjectSections() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROJECT_SECTIONS_KEY) || "null");
    if (!raw || !Array.isArray(raw.sections)) return;
    const seenIds = new Set();
    const seenPaths = new Set();
    const sections = [];
    for (const item of raw.sections) {
      if (!item || typeof item !== "object") continue;
      const id = typeof item.id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(item.id) ? item.id : "";
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      const name = (typeof item.name === "string" ? item.name.trim() : "").slice(0, 60) || "Section";
      const projects = [];
      for (const path of Array.isArray(item.projects) ? item.projects : []) {
        if (typeof path === "string" && path && !seenPaths.has(path)) {
          seenPaths.add(path);
          projects.push(path);
        }
      }
      sections.push({ id, name, projects, collapsed: !!item.collapsed });
    }
    if (!sections.some((sec) => sec.id === "projects"))
      sections.unshift({ id: "projects", name: "Projects", projects: [], collapsed: false });
    projectSections = sections;
  } catch {}
}
function saveProjectSections() {
  try {
    localStorage.setItem(
      PROJECT_SECTIONS_KEY,
      JSON.stringify({ sections: projectSections }),
    );
  } catch {}
}
function newProjectSectionId() {
  return (
    "sec-" +
    (globalThis.crypto?.randomUUID?.() ||
      Date.now().toString(36) + Math.random().toString(36).slice(2, 10))
  );
}
function reconcileProjectSections(paths) {
  const known = new Set(paths);
  const seen = new Set();
  let changed = false;
  for (const section of projectSections) {
    const next = [];
    for (const path of section.projects) {
      if (known.has(path) && !seen.has(path)) {
        next.push(path);
        seen.add(path);
      } else {
        changed = true;
      }
    }
    if (next.length !== section.projects.length) changed = true;
    section.projects = next;
  }
  const base = projectSections.find((section) => section.id === "projects");
  for (const path of [...paths].reverse()) {
    if (seen.has(path)) continue;
    base.projects.unshift(path);
    seen.add(path);
    changed = true;
  }
  if (changed) saveProjectSections();
}
function clearProjectDropMarks() {
  document
    .querySelectorAll("#projects .drop-before, #projects .drop-after, #projects .drop-into")
    .forEach((el) => el.classList.remove("drop-before", "drop-after", "drop-into"));
}
function moveProjectToSection(path, sectionId, beforePath = null, before = false) {
  if (!path) return;
  const target =
    projectSections.find((section) => section.id === sectionId) ||
    projectSections.find((section) => section.id === "projects");
  if (!target) return;
  for (const section of projectSections)
    section.projects = section.projects.filter((item) => item !== path);
  let at = target.projects.length;
  if (beforePath && beforePath !== path) {
    const index = target.projects.indexOf(beforePath);
    if (index >= 0) at = index + (before ? 0 : 1);
  }
  target.projects.splice(Math.max(0, Math.min(at, target.projects.length)), 0, path);
  saveProjectSections();
  sidebar();
  status("Moved project to " + target.name);
}
function placeChatMenu(menu, x, y) {
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(x, innerWidth - rect.width - 6)) + "px";
  menu.style.top = Math.max(6, Math.min(y, innerHeight - rect.height - 6)) + "px";
}
function showSidebarMenu(items, x, y) {
  const menu = $("chat-menu");
  menu.replaceChildren();
  for (const item of items) {
    if (item.separator) {
      const sep = document.createElement("div");
      sep.className = "menu-separator";
      sep.setAttribute("role", "separator");
      menu.append(sep);
      continue;
    }
    if (item.heading) {
      const heading = document.createElement("div");
      heading.className = "menu-heading";
      heading.textContent = item.heading;
      menu.append(heading);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    if (item.checked !== undefined) {
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", String(!!item.checked));
    } else {
      button.setAttribute("role", "menuitem");
    }
    if (item.danger) button.className = "danger";
    if (item.icon) {
      button.append(icon(item.icon));
    } else {
      const check = document.createElement("span");
      check.className = "menu-check";
      check.setAttribute("aria-hidden", "true");
      button.append(check);
    }
    const label = document.createElement("span");
    label.textContent = item.label;
    label.dir = "auto";
    button.append(label);
    if (item.checked) button.classList.add("checked");
    button.onclick = () => {
      closeChatMenu();
      item.run();
    };
    menu.append(button);
  }
  placeChatMenu(menu, x, y);
}
function openProjectMenu(path, x, y) {
  const items = [{ heading: "Move to section" }];
  for (const section of projectSections) {
    items.push({
      label: section.name,
      checked: section.projects.includes(path),
      run: () => moveProjectToSection(path, section.id),
    });
  }
  items.push(
    {
      label: "New section…",
      run: () => askSectionDialog({ type: "create", movePath: path }),
    },
    { separator: true },
    { label: "New chat", icon: "square-pen", run: () => create(path) },
  );
  showSidebarMenu(items, x, y);
}
function openSectionMenu(section, x, y) {
  const items = [
    {
      label: "New section…",
      icon: "folder-plus",
      run: () => askSectionDialog({ type: "create" }),
    },
    {
      label: "Rename section",
      icon: "square-pen",
      run: () => askSectionDialog({ type: "rename", section }),
    },
  ];
  if (section.id !== "projects")
    items.push({
      label: "Delete section",
      icon: "trash",
      danger: true,
      run: () => deleteProjectSection(section.id),
    });
  showSidebarMenu(items, x, y);
}
function askSectionDialog(action) {
  sectionDialogAction = action;
  const rename = action.type === "rename";
  $("section-dialog-title").textContent = rename ? "Rename section" : "New section";
  $("section-confirm").textContent = rename ? "Rename" : "Create";
  $("section-name").value = rename ? action.section.name : "";
  $("section-dialog").showModal();
  $("section-name").focus();
  $("section-name").select();
}
function deleteProjectSection(sectionId) {
  const section = projectSections.find((item) => item.id === sectionId);
  if (!section || section.id === "projects") return;
  const base = projectSections.find((item) => item.id === "projects");
  base.projects.unshift(...section.projects.filter((path) => !base.projects.includes(path)));
  projectSections = projectSections.filter((item) => item !== section);
  saveProjectSections();
  sidebar();
  status("Section deleted");
}
function sidebar() {
  const container = $("projects");
  container.replaceChildren();
  const q = $("query").value.trim().toLowerCase();
  const list = chats.filter(
    (c) =>
      !!c.archived === archivedView &&
      (!filtered || c.cwd === current?.cwd) &&
      [c.cwd, c.title, ...c.messages.map((m) => m.text)].some((x) =>
        x.toLowerCase().includes(q),
      ),
  );
  const thread = (c, parent) => {
    const button = row(
      c.title || "New chat",
      null,
      () => select(c),
      c === current,
      parent,
    );
    const title = button.firstChild;
    if (title) title.className = "thread-title";
    const status = document.createElement("span");
    status.className = "thread-status";
    status.setAttribute("aria-hidden", "true");
    button.append(status);
    button.classList.toggle("running", running === c);
    button.classList.toggle("unread", !!c.unread && c !== current);
    button._chat = c;
    button.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openChatMenu(c, e.clientX, e.clientY);
    });
  };
  if (recent) {
    list.forEach((c) => thread(c));
  } else {
    const allPaths = [...new Set(chats.map((c) => c.cwd).filter(Boolean))];
    reconcileProjectSections(allPaths);
    const visiblePaths = new Set(list.map((c) => c.cwd));
    const hideEmpty = !!q || filtered || archivedView;
    for (const section of projectSections) {
      const paths = section.projects.filter((path) => visiblePaths.has(path));
      if (!paths.length && hideEmpty) continue;
      const sectionEl = document.createElement("div");
      sectionEl.className = "project-section" + (section.collapsed ? " collapsed" : "");
      sectionEl.dataset.section = section.id;
      const sectionHead = document.createElement("div");
      sectionHead.className = "section-head";
      const sectionToggle = document.createElement("button");
      sectionToggle.type = "button";
      sectionToggle.className = "section-toggle";
      sectionToggle.title = section.name;
      sectionToggle.setAttribute("aria-expanded", String(!section.collapsed));
      sectionToggle.append(icon(section.collapsed ? "chevron-right" : "chevron-down"));
      const sectionName = document.createElement("span");
      sectionName.textContent = section.name;
      sectionName.dir = "auto";
      sectionToggle.append(sectionName);
      sectionToggle.onclick = () => {
        section.collapsed = !section.collapsed;
        saveProjectSections();
        sidebar();
      };
      const count = document.createElement("span");
      count.className = "section-count";
      count.textContent = String(section.projects.length);
      count.title =
        section.projects.length === 1 ? "1 project" : section.projects.length + " projects";
      sectionHead.append(sectionToggle, count);
      sectionHead.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSectionMenu(section, e.clientX, e.clientY);
      });
      sectionEl.append(sectionHead);
      sectionEl.addEventListener("dragover", (e) => {
        if (!draggedProject) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        clearProjectDropMarks();
        sectionEl.classList.add("drop-into");
      });
      sectionEl.addEventListener("drop", (e) => {
        if (!draggedProject) return;
        e.preventDefault();
        e.stopPropagation();
        const dragged = draggedProject;
        draggedProject = null;
        clearProjectDropMarks();
        moveProjectToSection(dragged, section.id);
      });
      const body = document.createElement("div");
      body.className = "section-body";
      if (!section.collapsed) {
        if (!paths.length) {
          const empty = document.createElement("div");
          empty.className = "section-empty";
          empty.textContent = "No projects";
          body.append(empty);
        }
        for (const path of paths) {
          const hide = closed.has(path) && !q;
          const name = path.split("/").pop() || "/";
          const group = document.createElement("div");
          group.className = "project-group";
          group.dataset.project = path;
          const head = document.createElement("div");
          head.className = "project-head";
          head.draggable = !q && !filtered;
          const toggle = row(
            name,
            hide ? "folder" : "folder-open",
            () => {
              if (hide) closed.delete(path);
              else closed.add(path);
              sidebar();
            },
            false,
            head,
          );
          toggle.classList.add("project-toggle");
          toggle.title = path;
          toggle.draggable = !q && !filtered;
          const add = document.createElement("button");
          add.type = "button";
          add.className = "project-new";
          add.title = "New chat in " + name;
          add.setAttribute("aria-label", "New chat in " + name);
          add.append(icon("plus"));
          add.onclick = (e) => {
            e.stopPropagation();
            create(path);
          };
          head.append(add);
          head.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openProjectMenu(path, e.clientX, e.clientY);
          });
          head.addEventListener("dragstart", (e) => {
            if (e.target.closest?.(".project-new")) {
              e.preventDefault();
              return;
            }
            draggedProject = path;
            group.classList.add("dragging");
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = "move";
              try {
                e.dataTransfer.setData("text/plain", "project:" + path);
                e.dataTransfer.setData("application/x-freehand-project", path);
              } catch {}
            }
          });
          head.addEventListener("dragend", () => {
            group.classList.remove("dragging");
            clearProjectDropMarks();
            draggedProject = null;
          });
          head.addEventListener("dragover", (e) => {
            if (!draggedProject || draggedProject === path) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            const rect = head.getBoundingClientRect();
            const before = e.clientY < rect.top + rect.height / 2;
            clearProjectDropMarks();
            group.classList.add(before ? "drop-before" : "drop-after");
          });
          head.addEventListener("drop", (e) => {
            if (!draggedProject || draggedProject === path) return;
            e.preventDefault();
            e.stopPropagation();
            const rect = head.getBoundingClientRect();
            const before = e.clientY < rect.top + rect.height / 2;
            const dragged = draggedProject;
            draggedProject = null;
            clearProjectDropMarks();
            moveProjectToSection(dragged, section.id, path, before);
          });
          group.append(head);
          if (!hide) list.filter((c) => c.cwd === path).forEach((c) => thread(c, group));
          body.append(group);
        }
      }
      sectionEl.append(body);
      container.append(sectionEl);
    }
    if (!q && !filtered && !archivedView) {
      const addSection = document.createElement("button");
      addSection.type = "button";
      addSection.className = "section-add";
      addSection.append(icon("plus"));
      const text = document.createElement("span");
      text.textContent = "New section";
      addSection.append(text);
      addSection.onclick = () => askSectionDialog({ type: "create" });
      container.append(addSection);
    }
  }
  if (archivedView && !list.length) {
    const empty = document.createElement("p");
    empty.className = "archived-empty";
    empty.textContent = "No archived chats";
    container.append(empty);
  }
  $("back").disabled = cursor <= 0;
  $("forward").disabled = cursor >= historyStack.length - 1;
}
function updateThreadStatus(chat) {
  if (!chat) return;
  const row = [...document.querySelectorAll("#projects .thread")].find(
    (row) => row._chat === chat,
  );
  if (!row) return;
  row.classList.toggle("running", running === chat);
  row.classList.toggle("unread", !!chat.unread && chat !== current);
}
function markUnread(chat) {
  if (!chat || current === chat || chat.unread) return;
  chat.unread = true;
  scheduleSave();
  updateThreadStatus(chat);
}
function sourceIcon(type) {
  return type === "web" ? "globe" : type === "clipboard" ? "clipboard" : "file-text";
}
function sourceKey(source) {
  return [source.type || "file", source.url || "", source.title || "", source.detail || ""].join("\0");
}
function addSource(chat, source) {
  if (!chat || !source) return false;
  if (!Array.isArray(chat.sources)) chat.sources = [];
  const item = {
    id:
      globalThis.crypto?.randomUUID?.() ||
      Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    type: source.type || "file",
    title: source.title || "Source",
    detail: source.detail || "",
    url: source.url || "",
    thumb: source.thumb || "",
    path: source.path || "",
    at: source.at || Date.now(),
  };
  const key = sourceKey(item);
  if (chat.sources.some((existing) => sourceKey(existing) === key)) return false;
  chat.sources.push(item);
  if (chat.sources.length > 100) chat.sources.splice(0, chat.sources.length - 100);
  scheduleSave();
  if (chat === current) renderSources();
  return item;
}
function makeSourceThumb(src) {
  return new Promise((resolve) => {
    if (!src) return resolve("");
    const image = new Image();
    image.onload = () => {
      try {
        const max = 320;
        const scale = Math.min(1, max / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
        canvas.height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      } catch {
        resolve("");
      }
    };
    image.onerror = () => resolve("");
    image.src = src;
  });
}
function sourceTime(at) {
  const d = new Date(Number(at) || Date.now());
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " · " + time;
}
function isImagePath(p) {
  return /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(String(p || ""));
}
function addAttachmentSources(chat, list) {
  for (const item of list || []) {
    const kind = attachmentKind(item);
    const clipboard = item.origin === "clipboard";
    const image = kind === "image" || isImagePath(item.path);
    const folder = item.path ? item.path.split("/").filter(Boolean).slice(-2, -1)[0] || "" : "";
    const detail = clipboard
      ? "Clipboard · " + sourceTime(Date.now())
      : [
          kind === "folder" ? "Folder" : image ? "Image" : "File",
          folder,
          formatAttachmentSize(item.size),
        ]
          .filter(Boolean)
          .join(" · ");
    const added = addSource(chat, {
      type: clipboard ? "clipboard" : "file",
      title: clipboard ? "Clipboard image" : item.name || (kind === "folder" ? "Folder" : image ? "Image" : "File"),
      detail,
      path: image ? "" : item.path || "",
    });
    if (!added) continue;
    const source = added;
    if (!image) continue;
    if (item.path) source.path = item.path;
    else if (item.src)
      api
        .storeImage(item.src)
        .then((stored) => {
          if (!stored) return;
          source.path = stored;
          scheduleSave();
        })
        .catch(() => {});
    if (!item.src) continue;
    makeSourceThumb(item.src).then((thumb) => {
      if (!thumb || !chat.sources?.includes(source)) return;
      source.thumb = thumb;
      if (chat === current) {
        renderSources();
        if ($("sources-dialog")?.open) openSourcesDialog();
      }
      scheduleSave();
    });
  }
}
function sourceFromToolEvent(e) {
  if (!e || e.type !== "tool_start") return null;
  const args = e.args || {};
  const query = typeof args.search_query === "string" ? args.search_query.trim().slice(0, 500) : "";
  let url = "";
  if (typeof args.source_url === "string") {
    try {
      const parsed = new URL(args.source_url);
      if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password)
        url = parsed.href;
    } catch {}
  }
  if (!query && !url) return null;
  return {
    type: "web",
    title: query ? "Web search · " + query : "Web search",
    detail: query || url,
    url,
  };
}
function sourceLabel(source) {
  const title = source?.title || "Source";
  return source?.type === "clipboard" && /^clipboard-\d+\.\w+$/i.test(title) ? "Clipboard image" : title;
}
function sourceOpenable(source) {
  return !!(source && (source.url || source.path));
}
function sourceRowElement(source, full = false) {
  const row = document.createElement(sourceOpenable(source) ? "button" : "div");
  if (sourceOpenable(source)) {
    row.type = "button";
    row.title = source.url ? "Open " + source.url : "Open " + (source.title || "source");
    row.onclick = () => openSource(source);
  }
  row.className = source.thumb ? "source-row has-thumb" : "source-row";
  let media;
  if (source.thumb) {
    media = new Image();
    media.src = source.thumb;
    media.alt = "";
    media.className = "source-thumb";
  } else {
    media = icon(sourceIcon(source.type));
  }
  row.append(media);
  const text = document.createElement("span");
  text.className = "source-text";
  const title = document.createElement("span");
  title.className = "source-title";
  title.textContent = sourceLabel(source);
  title.dir = "auto";
  text.append(title);
  if (full && source.detail && source.detail !== source.title) {
    const detail = document.createElement("span");
    detail.className = "source-detail";
    detail.textContent = source.detail;
    detail.dir = "auto";
    detail.title = source.detail;
    text.append(detail);
  }
  row.append(text);
  if (full && source.url) {
    const open = document.createElement("span");
    open.className = "source-open";
    open.textContent = "Open ↗";
    row.append(open);
  }
  return row;
}
function toggleMessageBookmark(m) {
  if (!m) return;
  if (m.bookmarked) {
    delete m.bookmarked;
    delete m.bookmarkedAt;
    status("Bookmark removed");
  } else {
    m.bookmarked = true;
    m.bookmarkedAt = Date.now();
    status("Message bookmarked");
  }
  save();
  messages(false);
  renderTimeline();
  renderBookmarks();
}
function bookmarkButton(m) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "bookmark" + (m?.bookmarked ? " saved" : "");
  button.title = m?.bookmarked ? "Remove bookmark" : "Bookmark message";
  button.setAttribute("aria-label", m?.bookmarked ? "Remove bookmark" : "Bookmark message");
  button.append(icon(m?.bookmarked ? "bookmark-fill" : "bookmark"));
  button.onclick = () => toggleMessageBookmark(m);
  return button;
}
function openBookmark(chat, index) {
  if (!chat) return;
  if (current !== chat) select(chat);
  const area = $("messages");
  const el = area?.querySelector('.message[data-msg="' + index + '"]');
  if (!el) return;
  const top =
    el.getBoundingClientRect().top -
    area.getBoundingClientRect().top +
    area.scrollTop -
    18;
  area.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  el.classList.add("bookmark-flash");
  setTimeout(() => el.classList.remove("bookmark-flash"), 1400);
}
function renderBookmarks() {
  const list = $("bookmark-list");
  if (!list) return;
  list.replaceChildren();
  const marked = [];
  for (const chat of chats) {
    if (chat.archived) continue;
    for (const [index, m] of (chat.messages || []).entries())
      if (m?.bookmarked) marked.push({ chat, index, m });
  }
  marked.sort(
    (a, b) =>
      (b.m.bookmarkedAt || b.m.at || 0) - (a.m.bookmarkedAt || a.m.at || 0),
  );
  const top = marked.slice(0, 5);
  if (!top.length) {
    const empty = document.createElement("div");
    empty.className = "source-empty";
    empty.textContent = "Bookmark replies to pin up to 5 of them here.";
    list.append(empty);
    return;
  }
  for (const { chat, index, m } of top) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "source-row bookmark-row";
    row.title =
      (chat.title || "New chat") + (chat.cwd ? " · " + chat.cwd : "");
    row.append(icon("bookmark-fill"));
    const text = document.createElement("span");
    text.className = "source-text";
    const title = document.createElement("span");
    title.className = "source-title";
    title.textContent =
      (m.text || (m.role === "assistant" ? "Reply" : "Message"))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60) || "Message";
    title.dir = "auto";
    const detail = document.createElement("span");
    detail.className = "source-detail";
    detail.textContent = chat.title || "New chat";
    detail.dir = "auto";
    text.append(title, detail);
    row.append(text);
    row.onclick = () => openBookmark(chat, index);
    list.append(row);
  }
}

const STATS_NS = "http://www.w3.org/2000/svg";
let statsSeq = 0;
function statsSvg(tag, attrs = {}) {
  const el = document.createElementNS(STATS_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}
function formatStatsTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
  if (v >= 1e6) return (v / 1e6).toFixed(v >= 10e6 ? 1 : 2) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(v >= 100e3 ? 0 : 1) + "K";
  return String(Math.round(v));
}
function formatStatsDuration(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return d + "d " + h + "h";
  if (h) return h + "h " + m + "m";
  if (m) return m + "m " + (s % 60) + "s";
  return s + "s";
}
function renderStatsSpark(calls) {
  const svg = $("stats-spark-svg");
  if (!svg) return;
  svg.replaceChildren();
  const values = (Array.isArray(calls) ? calls : [])
    .map((c) => Number(c?.input) || 0)
    .filter((v) => v > 0);
  const label = $("stats-spark-value");
  if (values.length < 2) {
    if (label) label.textContent = values.length ? formatStatsTokens(values[0]) : "—";
    svg.setAttribute("aria-label", "Waiting for more model calls");
    return;
  }
  const W = 262, H = 58, left = 4, right = W - 4, top = 8, bottom = H - 7;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const x = (i) => left + (i / (values.length - 1)) * (right - left);
  const y = (v) => top + (1 - (v - min) / span) * (bottom - top);
  const defs = statsSvg("defs");
  const grad = statsSvg("linearGradient", { id: "stats-spark-fill", x1: "0", y1: "0", x2: "0", y2: "1" });
  grad.append(
    statsSvg("stop", { offset: "0%", "stop-color": "#69a7ff", "stop-opacity": "0.42" }),
    statsSvg("stop", { offset: "100%", "stop-color": "#69a7ff", "stop-opacity": "0" }),
  );
  defs.append(grad);
  svg.append(defs);
  for (const frac of [0, 0.5, 1]) {
    const gy = top + frac * (bottom - top);
    svg.append(statsSvg("line", { class: "spark-grid", x1: left, y1: gy, x2: right, y2: gy }));
  }
  const pts = values.map((v, i) => [x(i), y(v)]);
  const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const area = line + " L" + x(values.length - 1).toFixed(1) + " " + bottom + " L" + x(0).toFixed(1) + " " + bottom + " Z";
  svg.append(statsSvg("path", { class: "spark-area", d: area }));
  svg.append(statsSvg("path", { class: "spark-line", d: line }));
  const last = pts.at(-1);
  svg.append(statsSvg("circle", { class: "spark-dot", cx: last[0], cy: last[1], r: 2.8 }));
  if (label) label.textContent = formatStatsTokens(values.at(-1));
  svg.setAttribute("aria-label", "Context tokens across the last " + values.length + " model calls, latest " + formatStatsTokens(values.at(-1)));
}
function renderChatStats(result, live = false) {
  const total = $("stats-total");
  if (!total) return;
  const pill = $("stats-status");
  const note = $("stats-note");
  if (pill) {
    pill.textContent = live ? "Active" : "Idle";
    pill.classList.toggle("live", !!live);
  }
  const empty = (message) => {
    total.textContent = "—";
    $("stats-cached").textContent = "—";
    $("stats-uncached").textContent = "—";
    $("stats-output").textContent = "—";
    $("stats-cache-pct").textContent = "—";
    for (const id of ["stats-context", "stats-cost", "stats-duration", "stats-calls", "stats-tools", "stats-latency"])
      $(id).textContent = "—";
    $("stats-spark-value").textContent = "—";
    for (const id of ["stats-seg-cached", "stats-seg-uncached", "stats-seg-output"]) {
      $(id).style.strokeDasharray = "0 100";
      $(id).style.strokeDashoffset = "0";
    }
    renderStatsSpark([]);
    if (note) note.textContent = message;
  };
  if (!result || result.error) {
    empty(result?.error || "Usage appears after the first reply in this chat.");
    return;
  }
  const input = Number(result.input) || 0;
  const cached = Number(result.cached) || 0;
  const uncached = Number(result.uncached) || 0;
  const output = Number(result.output) || 0;
  const all = cached + uncached + output;
  total.textContent = formatStatsTokens(all);
  $("stats-cached").textContent = formatStatsTokens(cached);
  $("stats-uncached").textContent = formatStatsTokens(uncached);
  $("stats-output").textContent = formatStatsTokens(output);
  $("stats-cache-pct").textContent = input ? Math.round((cached / input) * 100) + "%" : "—";
  const segments = [
    ["stats-seg-cached", cached],
    ["stats-seg-uncached", uncached],
    ["stats-seg-output", output],
  ];
  let offset = 0;
  for (const [id, value] of segments) {
    const pct = all ? (value / all) * 100 : 0;
    const el = $(id);
    el.style.strokeDasharray = pct.toFixed(2) + " " + (100 - pct).toFixed(2);
    el.style.strokeDashoffset = (-offset).toFixed(2);
    offset += pct;
  }
  $("stats-context").textContent = formatStatsTokens(result.context);
  $("stats-cost").textContent = result.costKnown === false ? "—" : "$" + (Number(result.costUsd) || 0).toFixed(2);
  $("stats-cost").title = "Estimated from model pricing, not billed amount";
  $("stats-duration").textContent = formatStatsDuration(result.elapsedMs);
  $("stats-calls").textContent = (Number(result.modelCalls) || 0).toLocaleString("en-US");
  const tools = Number(result.toolCalls) || 0;
  $("stats-tools").textContent = tools.toLocaleString("en-US");
  $("stats-tools").title = tools + " tool calls" + (result.bashCalls ? " · " + result.bashCalls + " bash" : "");
  $("stats-latency").textContent = result.modelCalls
    ? (Number(result.modelLatencyS) / result.modelCalls).toFixed(1) + "s"
    : "—";
  renderStatsSpark(result.calls);
  if (note) {
    const bits = [];
    if (result.lastModel) bits.push(result.lastModel);
    if (result.updatedAt) bits.push("updated " + formatTime(result.updatedAt));
    note.textContent = bits.join(" · ");
  }
}
async function refreshChatStats() {
  const chat = current;
  const session = chat?.session;
  const seq = ++statsSeq;
  if (!session || typeof api.chatStats !== "function") {
    renderChatStats(null, false);
    return;
  }
  try {
    const result = await api.chatStats(session);
    if (seq !== statsSeq || current !== chat) return;
    renderChatStats(result, chat === running);
  } catch (e) {
    if (seq !== statsSeq || current !== chat) return;
    renderChatStats({ error: e?.message || "Could not read chat usage" }, chat === running);
  }
}

function renderSources() {
  const list = $("source-list");
  if (!list) return;
  list.replaceChildren();
  const sources = Array.isArray(current?.sources) ? current.sources : [];
  if (!sources.length) {
    const empty = document.createElement("div");
    empty.className = "source-empty";
    empty.textContent = "Attached files, clipboard images and web searches appear here.";
    list.append(empty);
  } else {
    for (const source of sources.slice(-4).reverse())
      list.append(sourceRowElement(source));
  }
  const all = $("all");
  if (all) all.title = sources.length ? `View all ${sources.length} source${sources.length === 1 ? "" : "s"}` : "No sources yet";
}
async function openSource(source) {
  if (!sourceOpenable(source)) return false;
  try {
    if (source.url) {
      await api.openExternal(source.url);
    } else if (source.thumb || isImagePath(source.path)) {
      openImagePreview(await api.readImage(source.path, ""), sourceLabel(source));
    } else {
      await api.openPath(source.path);
    }
    return true;
  } catch (e) {
    status(e?.message || "Could not open source");
    return false;
  }
}
function openSourcesDialog() {
  const dialog = $("sources-dialog");
  const list = $("sources-all");
  list.replaceChildren();
  const sources = Array.isArray(current?.sources) ? current.sources : [];
  if (!sources.length) {
    const empty = document.createElement("div");
    empty.className = "source-empty";
    empty.textContent = "No sources yet";
    list.append(empty);
  } else {
    const latest = sources.slice().reverse();
    const groups = [
      ["Images", latest.filter((s) => s.thumb && !s.url)],
      ["Files", latest.filter((s) => !s.thumb && !s.url)],
      ["Web", latest.filter((s) => s.url)],
    ];
    for (const [label, items] of groups) {
      if (!items.length) continue;
      const group = document.createElement("section");
      group.className = "source-group";
      const heading = document.createElement("div");
      heading.className = "source-group-title";
      heading.textContent = `${label} · ${items.length}`;
      group.append(heading);
      for (const source of items) group.append(sourceRowElement(source, true));
      list.append(group);
    }
  }
  if (!dialog.open) dialog.showModal();
}
function renderChanges() {
  const repo = $("change-repo");
  const branch = $("change-branch");
  const stats = $("change-stats");
  const add = $("change-add");
  const del = $("change-del");
  const row = $("change-row");
  if (!repo || !branch || !stats || !add || !del || !row) return;
  const project = current?.cwd ? current.cwd.split("/").pop() : "";
  if (!current?.cwd) {
    repo.textContent = "No project";
    branch.textContent = "";
    stats.hidden = true;
    row.disabled = true;
    row.title = "Open a project to see changes";
    return;
  }
  row.disabled = false;
  row.title = gitState.loading ? "Refreshing changes…" : "Refresh changes";
  if (gitState.error) {
    repo.textContent = project || "Project";
    branch.textContent = "";
    stats.hidden = true;
    row.title = gitState.error;
    return;
  }
  repo.textContent = gitState.repo || project || "Project";
  branch.textContent = gitState.branch || "";
  add.textContent = "+" + Number(gitState.additions || 0);
  del.textContent = "-" + Number(gitState.deletions || 0);
  stats.hidden = !(Number(gitState.additions || 0) || Number(gitState.deletions || 0));
}
function renderChangesDialog() {
  const dialog = $("changes-dialog");
  const list = $("changes-list");
  const meta = $("changes-meta");
  if (!dialog || !list || !meta) return;
  list.replaceChildren();
  if (!dialog.open) return;
  if (!current?.cwd) {
    meta.textContent = "Open a project to see changes.";
    return;
  }
  const summary = [gitState.repo || current.cwd.split("/").pop() || "Project", gitState.branch]
    .filter(Boolean)
    .join(" · ");
  const adds = Number(gitState.additions || 0);
  const dels = Number(gitState.deletions || 0);
  meta.textContent = gitState.loading
    ? "Refreshing…"
    : gitState.error
      ? gitState.error
      : summary + (adds || dels ? `  +${adds} -${dels}` : "");
  if (gitState.loading) return;
  if (gitState.error) return;
  const files = Array.isArray(gitState.files) ? gitState.files : [];
  if (!files.length) {
    const empty = document.createElement("div");
    empty.className = "source-empty";
    empty.textContent = "No uncommitted changes.";
    list.append(empty);
    return;
  }
  for (const file of files) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "change-file";
    row.title = "View diff";
    row.onclick = () => openDiffFile(file.path);
    const name = document.createElement("span");
    name.className = "change-file-name";
    name.textContent = file.path;
    name.title = file.path;
    row.append(name);
    if (file.untracked) {
      const tag = document.createElement("span");
      tag.className = "change-file-tag";
      tag.textContent = "untracked";
      row.append(tag);
    } else {
      if (Number(file.additions || 0)) {
        const add = document.createElement("span");
        add.className = "change-add";
        add.textContent = "+" + Number(file.additions);
        row.append(add);
      }
      if (Number(file.deletions || 0)) {
        const del = document.createElement("span");
        del.className = "change-del";
        del.textContent = "-" + Number(file.deletions);
        row.append(del);
      }
    }
    list.append(row);
  }
}
function diffFileExt(file) {
  const name = String(file || "").split("/").pop() || "";
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
}
function diffBadge(file) {
  const ext = diffFileExt(file);
  const map = {
    js: "JS", jsx: "JS", mjs: "JS", cjs: "JS",
    ts: "TS", tsx: "TS",
    json: "{}", css: "CSS", scss: "CSS", html: "HTML", htm: "HTML",
    vue: "VUE", svelte: "SVELTE", py: "PY", rb: "RB", go: "GO", rs: "RS",
    java: "JAVA", c: "C", h: "C", cpp: "C++", cc: "C++", md: "MD",
    sh: "SH", bash: "SH", zsh: "SH", yml: "YAML", yaml: "YAML",
    xml: "XML", sql: "SQL", php: "PHP", txt: "TXT",
  };
  return map[ext] || (ext ? ext.toUpperCase().slice(0, 5) : "FILE");
}
const DIFF_KEYWORDS = new Set(
  ("const let var function async await return if else for of in new class extends import from " +
    "export default try catch finally throw typeof instanceof switch case break continue while do " +
    "yield true false null undefined this static get set interface type enum implements public " +
    "private protected readonly as void delete super def elif not and or is None True False " +
    "except raise with lambda pass global nonlocal assert del struct fn pub mut impl use mod " +
    "match where package func go defer chan select map range").split(" "),
);
function highlightDiffText(text, ext) {
  const span = document.createElement("span");
  span.className = "diff-code-text";
  if (!text) return span;
  const hashComment = /^(py|pyw|sh|bash|zsh|yml|yaml|rb|toml|ini)$/.test(ext);
  const comment = hashComment ? "#[^\\n]*" : "//[^\\n]*|/\\*[^\\n]*?\\*/";
  const pattern = new RegExp(
    `(${comment})|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)`,
    "g",
  );
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) span.append(text.slice(last, match.index));
    const token = document.createElement("span");
    if (match[1]) token.className = "tok-comment";
    else if (match[2]) token.className = "tok-string";
    else if (match[3]) token.className = "tok-number";
    else if (DIFF_KEYWORDS.has(match[4])) token.className = "tok-keyword";
    else token.className = "tok-plain";
    token.textContent = match[0];
    span.append(token);
    last = match.index + match[0].length;
  }
  if (last < text.length) span.append(text.slice(last));
  return span;
}
function renderDiff(result) {
  const box = $("diff-lines");
  if (!box) return;
  box.replaceChildren();
  const file = result?.path || $("changes-heading").textContent || "";
  const ext = diffFileExt(file);
  const lines = Array.isArray(result?.lines) ? result.lines : [];
  if (!lines.length) {
    const empty = document.createElement("div");
    empty.className = "source-empty";
    empty.textContent = "No changes to show.";
    box.append(empty);
    return;
  }
  const table = document.createElement("div");
  table.className = "diff-table";
  for (const line of lines) {
    if (line.type === "gap") {
      const gap = document.createElement("div");
      gap.className = "diff-gap";
      const mark = document.createElement("span");
      mark.className = "diff-gap-icon";
      mark.append(icon("chevrons-up-down"));
      const label = document.createElement("span");
      label.className = "diff-gap-text";
      label.textContent = `${line.count} unmodified line${line.count === 1 ? "" : "s"}`;
      gap.append(mark, label);
      table.append(gap);
      continue;
    }
    const row = document.createElement("div");
    row.className = "diff-row diff-" + line.type;
    const num = document.createElement("span");
    num.className = "diff-num";
    num.textContent =
      line.type === "del" ? line.oldNumber ?? "" : line.newNumber ?? line.oldNumber ?? "";
    const code = document.createElement("span");
    code.className = "diff-code";
    code.append(highlightDiffText(line.text ?? "", ext));
    row.append(num, code);
    table.append(row);
  }
  box.append(table);
}
function showChangesList() {
  const dialog = $("changes-dialog");
  if (!dialog) return;
  dialog.classList.remove("diff-open");
  $("changes-meta").hidden = false;
  $("changes-list").hidden = false;
  $("diff-view").hidden = true;
  $("diff-back").hidden = true;
  $("diff-badge").hidden = true;
  $("diff-stats").hidden = true;
  const heading = $("changes-heading");
  heading.textContent = "Changes";
  heading.removeAttribute("title");
  renderChangesDialog();
}
async function openDiffFile(file) {
  const dialog = $("changes-dialog");
  if (!dialog || !file) return;
  const seq = ++diffSeq;
  dialog.classList.add("diff-open");
  $("changes-meta").hidden = true;
  $("changes-list").hidden = true;
  $("diff-view").hidden = false;
  $("diff-back").hidden = false;
  $("diff-badge").hidden = false;
  $("diff-stats").hidden = false;
  $("diff-add").hidden = true;
  $("diff-del").hidden = true;
  const heading = $("changes-heading");
  heading.textContent = file;
  heading.title = file;
  $("diff-badge").textContent = diffBadge(file);
  const box = $("diff-lines");
  box.replaceChildren();
  const note = document.createElement("div");
  note.className = "source-empty";
  note.textContent = "Loading diff…";
  box.append(note);
  const chat = current;
  if (!chat?.cwd) {
    note.textContent = "Open a project to see changes.";
    return;
  }
  try {
    const result = await api.gitDiff(chat.cwd, file);
    if (seq !== diffSeq || current !== chat) return;
    const adds = Number(result.additions || 0);
    const dels = Number(result.deletions || 0);
    $("diff-add").textContent = "+" + adds;
    $("diff-add").hidden = !adds;
    $("diff-del").textContent = "-" + dels;
    $("diff-del").hidden = !dels;
    $("diff-stats").hidden = !(adds || dels);
    renderDiff(result);
  } catch (e) {
    if (seq !== diffSeq || current !== chat) return;
    box.replaceChildren();
    const error = document.createElement("div");
    error.className = "source-empty";
    error.textContent = e.message || "Could not load diff";
    box.append(error);
  }
}
function openChangesDialog() {
  const dialog = $("changes-dialog");
  if (!dialog) return;
  if (!dialog.open) dialog.showModal();
  showChangesList();
  refreshChanges();
}
async function refreshChanges(chat = current) {
  const seq = ++gitSeq;
  if (!chat?.cwd) {
    gitState = { repo: "", branch: "", additions: 0, deletions: 0, untracked: 0, files: [], loading: false, error: "" };
    renderChanges();
    renderChangesDialog();
    return;
  }
  gitState = {
    ...gitState,
    repo: gitState.repo || chat.cwd.split("/").pop() || "Project",
    loading: true,
    error: "",
  };
  renderChanges();
  renderChangesDialog();
  try {
    const result = await api.gitStatus(chat.cwd);
    if (seq !== gitSeq || current !== chat) return;
    gitState = {
      repo: result.repo || chat.cwd.split("/").pop() || "Project",
      branch: result.branch || "",
      additions: Number(result.additions || 0),
      deletions: Number(result.deletions || 0),
      untracked: Number(result.untracked || 0),
      files: Array.isArray(result.files) ? result.files : [],
      loading: false,
      error: result.error || "",
    };
    renderChanges();
    renderChangesDialog();
  } catch (e) {
    if (seq !== gitSeq || current !== chat) return;
    gitState = {
      repo: chat.cwd.split("/").pop() || "Project",
      branch: "",
      additions: 0,
      deletions: 0,
      untracked: 0,
      files: [],
      loading: false,
      error: e.message || "Could not read changes",
    };
    renderChanges();
    renderChangesDialog();
  }
}
function draw() {
  sidebar();
  $("title").textContent = current?.title || "New chat";
  $("rename").disabled = !current;
  $("export").disabled = !current?.messages.length;
  $("choose").lastChild.textContent =
    current?.cwd.split("/").pop() || "Open project";
  renderPicker();
  $("welcome").hidden = !!current?.messages.length;
  $("send").replaceChildren(icon(running ? "square" : "arrow-up"));
  $("send").title = running ? "Stop" : "Send";
  status("");
  renderStatusModel();
  renderSources();
  renderBookmarks();
  refreshChatStats();
  renderChanges();
  messages(true);
  renderTimeline();
  renderWaiting();
}
const IMAGES_MAX = 8;
const FILES_MAX = 20;
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
function attachmentKind(a) {
  return a?.kind || "image";
}
function formatAttachmentSize(size) {
  const n = Number(size);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
  return (n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB";
}
function attachmentSrc(a) {
  return a.src || `data:${a.type || "image/png"};base64,${a.data || ""}`;
}
const markdownImages = new Map();
const markdownImageLoads = new Map();
const IMAGE_CACHE_LIMIT = 64;
function applyMarkdownImageSize(img, width, height) {
  if (!width || !height) return;
  img.style.width = `min(${width}px, 50%, calc(68vh * ${width} / ${height}))`;
  img.style.height = "auto";
  img.style.aspectRatio = `${width} / ${height}`;
}
function markdownImageSize(img, info) {
  const width = img.naturalWidth, height = img.naturalHeight;
  if (!width || !height) return;
  info.width = width;
  info.height = height;
  if (img.isConnected) applyMarkdownImageSize(img, width, height);
}
function imageNode(alt, src) {
  const img = document.createElement("img");
  img.className = "markdown-image";
  img.alt = alt || "";
  img.loading = "lazy";
  const spec = src.trim().replace(/^<|>$/g, "");
  const key = (current?.cwd || "") + "\0" + spec;
  img.onclick = () => {
    if (img.src) openImagePreview(img.src, img.alt);
  };
  const cached = markdownImages.get(key);
  if (cached) {
    markdownImages.delete(key);
    markdownImages.set(key, cached);
    applyMarkdownImageSize(img, cached.width, cached.height);
    if (!cached.width || !cached.height) {
      img.addEventListener("load", () => markdownImageSize(img, cached), { once: true });
      img.src = cached.url;
      if (img.complete && img.naturalWidth) markdownImageSize(img, cached);
    } else {
      img.src = cached.url;
    }
    return img;
  }
  let pending = markdownImageLoads.get(key);
  if (!pending) {
    pending = api.readImage(spec, current?.cwd || "");
    markdownImageLoads.set(key, pending);
  }
  pending
    .then((url) => {
      markdownImageLoads.delete(key);
      if (!url) {
        img.classList.add("missing");
        return;
      }
      const info = { url, width: 0, height: 0 };
      markdownImages.set(key, info);
      if (markdownImages.size > IMAGE_CACHE_LIMIT)
        markdownImages.delete(markdownImages.keys().next().value);
      if (!img.isConnected) return;
      img.addEventListener("load", () => markdownImageSize(img, info), { once: true });
      img.src = url;
      if (img.complete && img.naturalWidth) markdownImageSize(img, info);
    })
    .catch(() => {
      markdownImageLoads.delete(key);
      img.classList.add("missing");
    });
  return img;
}
function openImagePreview(src, alt) {
  const overlay = document.createElement("dialog");
  overlay.className = "image-lightbox";
  overlay.setAttribute("aria-label", alt || "Image preview");
  const pic = document.createElement("img");
  pic.src = src;
  pic.alt = alt || "";
  overlay.append(pic);
  overlay.addEventListener("close", () => overlay.remove(), { once: true });
  overlay.onclick = () => {
    if (overlay.open) overlay.close();
  };
  document.body.append(overlay);
  overlay.showModal();
}
function attachmentNode(a) {
  const kind = attachmentKind(a);
  if (kind === "image") {
    const img = document.createElement("img");
    img.src = attachmentSrc(a);
    img.alt = a.name || "Image";
    img.title = a.name || "Image";
    img.onclick = () => {
      if (img.src) openImagePreview(img.src, img.alt);
    };
    return img;
  }
  const chip = document.createElement("span");
  chip.className = "attachment-file";
  chip.title = [a.path || a.name || "", formatAttachmentSize(a.size)]
    .filter(Boolean)
    .join("\n");
  chip.append(icon(kind === "folder" ? "folder" : "file-text"));
  const name = document.createElement("span");
  name.className = "attachment-name";
  name.textContent = a.name || (kind === "folder" ? "Folder" : "File");
  chip.append(name);
  return chip;
}
function serializeAttachments(list) {
  return (list || [])
    .filter((a) => attachmentKind(a) === "image" && a.data)
    .map((a) => ({ name: a.name || "image", data: a.data }));
}
function serializeFiles(list) {
  return (list || [])
    .filter((a) => attachmentKind(a) !== "image" && a.path)
    .map((a) => ({
      name: a.name || "file",
      path: a.path,
      kind: attachmentKind(a),
    }));
}
function cleanAttachments(list) {
  return (list || [])
    .filter((a) => a && typeof a === "object")
    .map((a) => {
      const kind = attachmentKind(a);
      if (kind === "image")
        return {
          kind: "image",
          name: a.name || "image",
          type: a.type || "image/png",
          data: a.data || "",
          ...(a.src ? { src: a.src } : {}),
        };
      return {
        kind,
        name: a.name || (kind === "folder" ? "Folder" : "File"),
        path: a.path || "",
        ...(Number.isFinite(Number(a.size)) ? { size: Number(a.size) } : {}),
      };
    });
}
function renderAttachments() {
  if (attachments.length) suggestion.clear();
  const boxEl = $("attachments");
  boxEl.replaceChildren();
  boxEl.hidden = !attachments.length;
  attachments.forEach((a, index) => {
    const item = document.createElement("div");
    item.className = "attachment";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Remove attachment";
    remove.setAttribute("aria-label", "Remove attachment");
    remove.onclick = () => {
      attachments.splice(index, 1);
      renderAttachments();
      scheduleDraftSave();
      box.focus();
    };
    item.append(attachmentNode(a), remove);
    boxEl.append(item);
  });
}
function addAttachmentList(list) {
  let changed = false;
  let note = "";
  for (const a of list || []) {
    if (!a) continue;
    const kind = attachmentKind(a);
    const images = attachments.filter((x) => attachmentKind(x) === "image").length;
    const files = attachments.length - images;
    if (kind === "image" && images >= IMAGES_MAX) {
      note = `Maximum ${IMAGES_MAX} images per message`;
      continue;
    }
    if (kind !== "image" && files >= FILES_MAX) {
      note = `Maximum ${FILES_MAX} files and folders per message`;
      continue;
    }
    attachments.push(a);
    changed = true;
  }
  if (note) status(note);
  if (changed) {
    renderAttachments();
    scheduleDraftSave();
  }
  box.focus();
  return changed;
}
function readImageFile(file, origin = "file") {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("Could not read image"));
    reader.onload = () => {
      const url = String(reader.result || "");
      const comma = url.indexOf(",");
      const type =
        file.type ||
        (comma > 5 ? url.slice(5, comma).split(";")[0] : "image/png");
      if (!/^image\/(png|jpeg|jpg|gif|webp)$/i.test(type)) {
        reject(Error("Only PNG, JPEG, GIF and WebP images are supported"));
        return;
      }
      const data = comma >= 0 ? url.slice(comma + 1) : "";
      if (!data) {
        reject(Error("Image is empty"));
        return;
      }
      const ext = type.split("/")[1].replace("jpeg", "jpg");
      resolve({
        kind: "image",
        name:
          origin === "clipboard"
            ? `clipboard-${Date.now()}.${ext}`
            : file.name || `pasted-${Date.now()}.${ext}`,
        type,
        data,
        src: url,
        origin,
      });
    };
    reader.readAsDataURL(file);
  });
}
async function addFiles(files, origin = "file") {
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  for (const file of list) {
    if ((file.type || "").startsWith("image/")) {
      try {
        if (file.size > IMAGE_MAX_BYTES)
          throw Error("Each image must be under 4 MB");
        addAttachmentList([await readImageFile(file, origin)]);
      } catch (e) {
        status(e.message);
      }
      continue;
    }
    const path =
      typeof api.pathForFile === "function" ? api.pathForFile(file) : "";
    if (!path) {
      status("Only images can be pasted from the clipboard");
      continue;
    }
    try {
      const [item] = await api.attachmentInfo([path]);
      if (item) addAttachmentList([item]);
    } catch (e) {
      status(e.message || "Could not read attachment");
    }
  }
}
async function pickAttachments() {
  try {
    const list = await api.pickAttachments();
    if (list?.length) addAttachmentList(list);
  } catch (e) {
    status(e.message || "Could not read attachments");
  }
}
function keysInverted() {
  return localStorage.getItem("swapSendKeys") === "1";
}
function pendingFor(chat) {
  if (!waiting.has(chat)) waiting.set(chat, []);
  return waiting.get(chat);
}
function localQueueId() {
  return "local-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function clearQueueDropMarks() {
  document
    .querySelectorAll(".waiting-row.drop-before, .waiting-row.drop-after")
    .forEach((row) => row.classList.remove("drop-before", "drop-after"));
}
async function commitQueueEdit(item, value) {
  const text = value.trim();
  if (!text) return status("Message cannot be empty");
  const backend = current === running && item.id && !String(item.id).startsWith("local-");
  if (backend && !current?.session) return status("Session is still starting…");
  if (!backend) {
    item.text = text;
    editingQueued = null;
    waitingExpanded = false;
    persistQueue(current);
    renderWaiting();
    return;
  }
  try {
    await api.editQueue({
      session: current.session,
      cwd: current.cwd,
      queue_id: item.id,
      text,
    });
    editingQueued = null;
    waitingExpanded = false;
    renderWaiting();
  } catch (e) {
    status(e.message || "Could not edit the queued message");
  }
}
async function reorderWaiting(ids) {
  const chat = current;
  if (!chat) return;
  const list = pendingFor(chat);
  const byId = new Map(list.map((item) => [item.id, item]));
  if (ids.length !== list.length || ids.some((id) => !byId.has(id))) return;
  const previous = list.slice();
  const next = ids.map((id) => byId.get(id));
  waiting.set(chat, next);
  waitingExpanded = false;
  persistQueue(chat);
  renderWaiting();
  const backend =
    chat === running &&
    !!chat.session &&
    ids.every((id) => id && !String(id).startsWith("local-"));
  if (!backend) return;
  try {
    await api.reorderQueue({
      session: chat.session,
      cwd: chat.cwd,
      order: ids,
    });
  } catch (e) {
    if (current === chat) {
      waiting.set(chat, previous);
      persistQueue(chat);
      renderWaiting();
    }
    status(e.message || "Could not reorder the queue");
  }
}
function renderWaiting() {
  const boxEl = $("waiting");
  const list = current ? pendingFor(current) : [];
  boxEl.replaceChildren();
  boxEl.hidden = !list.length;
  if (editingQueued && !list.some((item) => item.id === editingQueued))
    editingQueued = null;
  if (list.length < 2) waitingExpanded = false;
  const rows = [];
  list.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "waiting-row";
    row.dataset.id = item.id || "";
    const editing = editingQueued === item.id;
    if (editing) row.classList.add("editing");
    const label = document.createElement("span");
    label.className = "waiting-mode";
    label.textContent = item.mode === "queue" ? "Queue" : "Steer";
    label.title =
      item.mode === "queue"
        ? "Sent as a new turn after this one finishes"
        : "Sent to the running turn";
    const drag = document.createElement("span");
    drag.className = "waiting-drag";
    drag.textContent = "⋮⋮";
    drag.title = "Drag to reorder";
    drag.setAttribute("aria-hidden", "true");
    const remove = document.createElement("button");
    remove.textContent = "×";
    remove.title = "Remove from queue";
    remove.setAttribute("aria-label", "Remove from queue");
    remove.onclick = async () => {
      if (!current?.session) return;
      if (running !== current) {
        dropWaiting(current, { queue_id: item.id, text: item.text });
        waitingExpanded = false;
        persistQueue(current);
        renderWaiting();
        return;
      }
      try {
        await api.unqueue({
          session: current.session,
          text: item.text,
          queue_id: item.id,
        });
      } catch (e) {
        status(e.message);
      }
    };
    row.append(label);
    if (index === 0) {
      const count = document.createElement("span");
      count.className = "waiting-count";
      count.textContent = String(list.length);
      count.title = `${list.length} messages in queue`;
      row.append(count);
    }
    if (editing) {
      const edit = document.createElement("div");
      edit.className = "waiting-edit";
      const input = document.createElement("textarea");
      input.className = "waiting-edit-input";
      input.value = item.text;
      input.dir = "auto";
      input.setAttribute("aria-label", "Edit queued message");
      const actions = document.createElement("div");
      actions.className = "waiting-edit-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.onclick = () => {
        editingQueued = null;
        renderWaiting();
      };
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "save";
      saveBtn.textContent = "Save";
      saveBtn.onclick = () => commitQueueEdit(item, input.value);
      input.onkeydown = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cancel.onclick();
        } else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          saveBtn.onclick();
        }
      };
      actions.append(cancel, saveBtn);
      edit.append(input, actions);
      row.append(edit, remove);
      requestAnimationFrame(() => {
        if (!input.isConnected) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
    } else {
      const text = document.createElement("span");
      text.className = "waiting-text";
      text.textContent = item.text;
      text.dir = "auto";
      const editBtn = document.createElement("button");
      editBtn.className = "waiting-edit-btn";
      editBtn.title = "Edit queued message";
      editBtn.setAttribute("aria-label", "Edit queued message");
      editBtn.append(icon("square-pen"));
      editBtn.onclick = () => {
        editingQueued = item.id;
        renderWaiting();
      };
      row.append(text);
      if (item.images?.length) {
        const pics = document.createElement("span");
        pics.className = "waiting-images";
        for (const a of item.images.slice(0, 4)) pics.append(attachmentNode(a));
        row.append(pics);
      }
      if (index === 0 && list.length > 1) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "waiting-toggle";
        toggle.classList.toggle("expanded", waitingExpanded);
        toggle.title = waitingExpanded
          ? "Hide queued messages"
          : `Show all ${list.length} queued messages`;
        toggle.setAttribute("aria-label", toggle.title);
        toggle.setAttribute("aria-expanded", String(waitingExpanded));
        toggle.append(icon("chevron-down"));
        toggle.onclick = () => {
          waitingExpanded = !waitingExpanded;
          renderWaiting();
        };
        row.append(toggle);
      }
      row.append(editBtn, remove);
      if (item.id) {
        row.draggable = true;
        row.ondragstart = (e) => {
          draggedQueueId = item.id;
          row.classList.add("dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            try {
              e.dataTransfer.setData("text/plain", item.id);
            } catch {}
          }
        };
        row.ondragend = () => {
          row.classList.remove("dragging");
          clearQueueDropMarks();
          draggedQueueId = null;
        };
        row.ondragover = (e) => {
          if (!draggedQueueId || draggedQueueId === item.id) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          const r = row.getBoundingClientRect();
          const before = e.clientY < r.top + r.height / 2;
          for (const other of boxEl.querySelectorAll(".waiting-row"))
            other.classList.remove("drop-before", "drop-after");
          row.classList.add(before ? "drop-before" : "drop-after");
        };
        row.ondrop = (e) => {
          e.preventDefault();
          const dragged =
            draggedQueueId || e.dataTransfer?.getData("text/plain") || "";
          const r = row.getBoundingClientRect();
          const before = e.clientY < r.top + r.height / 2;
          clearQueueDropMarks();
          if (!dragged || dragged === item.id) return;
          const ids = pendingFor(current).map((x) => x.id);
          if (!ids.includes(dragged) || !ids.includes(item.id)) return;
          const order = ids.filter((id) => id !== dragged);
          let at = order.indexOf(item.id);
          if (!before) at += 1;
          order.splice(at, 0, dragged);
          draggedQueueId = null;
          reorderWaiting(order);
        };
      }
    }
    rows.push(row);
    if (!editing) row.insertBefore(drag, row.firstChild);
  });
  const head = rows.shift();
  if (head) boxEl.append(head);
  if (rows.length && waitingExpanded) {
    const more = document.createElement("div");
    more.className = "waiting-more";
    more.setAttribute("role", "region");
    more.setAttribute("aria-label", "More queued messages");
    more.append(...rows);
    boxEl.append(more);
  }
}
function promotedSteerIds(chat) {
  if (!promotedSteers.has(chat)) promotedSteers.set(chat, new Set());
  return promotedSteers.get(chat);
}
function markPromotedSteer(chat, id) {
  if (chat && id) promotedSteerIds(chat).add(id);
}
function clearPendingSteers(chat) {
  if (!chat?.messages?.length) return false;
  let removed = false;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    if (chat.messages[i].role === "user" && chat.messages[i].steerPending) {
      chat.messages.splice(i, 1);
      removed = true;
    }
  }
  return removed;
}
function syncWaiting(chat, state) {
  if (!chat || !state) return;
  const entries = Array.isArray(state.queued_messages)
    ? state.queued_messages
    : (state.queued || []).map((text) => ({ text }));
  const previous = waiting.get(chat) || [];
  const seen = promotedSteerIds(chat);
  const queue = [];
  let promoted = false;
  for (const entry of entries) {
    const mode = entry.mode || "steer";
    const old = previous.find((x) =>
      entry.id
        ? x.id === entry.id
        : x.text === entry.text && x.mode === mode,
    );
    const local = localPending.get((entry.text || "(see the attachment)") + "\0" + mode);
    const files = Array.isArray(entry.files)
      ? cleanAttachments(entry.files)
      : [];
    const item = {
      id: entry.id || old?.id || localQueueId(),
      text: entry.text,
      mode,
      images: old?.images?.length ? old.images : local || files,
    };
    if (mode !== "steer") {
      queue.push(item);
      continue;
    }
    if (item.id && seen.has(item.id)) continue;
    if (item.id) seen.add(item.id);
    const last = chat.messages.at(-1);
    if (last && last.role === "assistant" && !last.text) chat.messages.pop();
    const message = { role: "user", text: item.text || "", queued: true, at: Date.now() };
    if (item.images?.length) message.images = item.images;
    if (item.id)
      Object.defineProperty(message, "steerId", {
        value: item.id,
        enumerable: false,
        configurable: true,
      });
    Object.defineProperty(message, "steerPending", {
      value: true,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    chat.messages.push(message);
    const key = (item.text || "(see the attachment)") + "\0steer";
    if (localPending.get(key) === item.images) localPending.delete(key);
    promoted = true;
  }
  waiting.set(chat, queue);
  persistQueue(chat);
  if (current === chat) {
    waitingExpanded = false;
    renderWaiting();
    if (promoted) messages(false);
  }
}
function dropWaiting(chat, ev) {
  const list = chat && waiting.get(chat);
  if (!list || !list.length) return null;
  let index = -1;
  if (ev?.queue_id) index = list.findIndex((x) => x.id === ev.queue_id);
  if (index < 0 && ev?.text)
    index = list.findIndex((x) => x.text === ev.text);
  if (index < 0) return null;
  const removed = list.splice(index, 1)[0];
  const key = (removed.text || "(see the attachment)") + "\0" + (removed.mode || "steer");
  if (localPending.get(key) === removed.images) localPending.delete(key);
  persistQueue(chat);
  return removed;
}
function cleanQueueImages(images) {
  return cleanAttachments(images);
}
function persistQueue(chat) {
  if (!chat) return;
  const list = waiting.get(chat) || [];
  if (list.length)
    chat.queue = list.map((item) => ({
      ...(item.id ? { id: item.id } : {}),
      text: item.text || "",
      mode: item.mode === "queue" ? "queue" : "steer",
      ...(item.images?.length
        ? { images: cleanQueueImages(item.images) }
        : {}),
    }));
  else delete chat.queue;
  save();
}
function hydrateQueue(chat) {
  const items = Array.isArray(chat?.queue) ? chat.queue : [];
  if (!items.length) {
    waiting.delete(chat);
    return;
  }
  waiting.set(
    chat,
    items.map((item) => ({
      id: item.id || localQueueId(),
      text: String(item.text || ""),
      mode: item.mode === "queue" ? "queue" : "steer",
      images: cleanQueueImages(item.images),
    })),
  );
}
function formatTime(at) {
  const date = new Date(at);
  return (
    String(date.getHours()).padStart(2, "0") +
    ":" +
    String(date.getMinutes()).padStart(2, "0")
  );
}
const messageUi = new WeakMap();
function uiFor(m) {
  let ui = messageUi.get(m);
  if (!ui) messageUi.set(m, (ui = { stepsOpen: true, openStep: -1 }));
  return ui;
}
function stepsFor(m) {
  if (!Array.isArray(m.steps)) m.steps = [];
  return m.steps;
}
function addStep(reply, step) {
  const s = { status: "running", at: Date.now(), ...step };
  stepsFor(reply).push(s);
  return s;
}
function closeSteps(reply, kinds, status = "done", endedAt = Date.now()) {
  if (!Array.isArray(reply.steps)) return;
  for (const step of reply.steps) {
    if (step.status !== "running") continue;
    if (kinds && !kinds.includes(step.kind)) continue;
    step.status = status;
    step.endedAt = endedAt;
  }
}
function recoverRunningSteps(chat, status = "stopped") {
  let changed = false;
  for (const message of chat?.messages || []) {
    if (!Array.isArray(message.steps)) continue;
    for (const step of message.steps) {
      if (step.status !== "running") continue;
      step.status = status;
      step.endedAt = step.endedAt || step.at || Date.now();
      changed = true;
    }
  }
  return changed;
}
const phases = ["waiting", "thinking", "writing", "retry"];
function phase(reply, kind, label, extra = {}) {
  const last = stepsFor(reply).at(-1);
  if (last?.status === "running" && last.kind === kind && kind !== "retry") return false;
  closeSteps(reply, phases);
  addStep(reply, {kind, label, ...extra});
  return true;
}
function spanText(ms, live) {
  const total = Math.max(0, ms) / 1000;
  if (total < 60) return live ? Math.floor(total) + "s" : total.toFixed(1) + "s";
  const seconds = live ? Math.floor(total) : Math.round(total);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m " + (seconds % 60) + "s";
  return Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
}
function totalClock(el, now) {
  const start = Number(el.dataset.start);
  const done = el.dataset.end;
  el.textContent = spanText((done ? Number(done) : now) - start, !done);
}
function stepClock(time, now) {
  const seconds = Math.max(0, Math.floor((now - Number(time.dataset.start)) / 1000));
  const remaining = Math.ceil((Number(time.dataset.retryAt) - now) / 1000);
  time.textContent = remaining > 0 ? "in " + remaining + "s" : seconds + "s";
}
setInterval(() => {
  const now = Date.now();
  document.querySelectorAll(".step-time[data-start]").forEach(time => stepClock(time, now));
  document.querySelectorAll(".steps-total[data-start]").forEach(el => totalClock(el, now));
}, 1000);
function stepDetail(step) {
  let text = "";
  if (step.command) text += "$ " + step.command;
  if (step.output) text += (text ? "\n\n" : "") + step.output;
  if (step.result) text += (text ? "\n" : "") + step.result;
  return text;
}
const STEPS_VISIBLE = 3;
function renderSteps(m) {
  const ui = uiFor(m);
  const wrap = document.createElement("div");
  wrap.className = "steps";
  wrap.dir = "ltr";
  const head = document.createElement("button");
  head.type = "button";
  head.className = "steps-head";
  head.append(icon(ui.stepsOpen ? "chevron-down" : "chevron-right"));
  const running = m.steps.filter((s) => s.status === "running").length;
  const count = document.createElement("span");
  count.textContent =
    `${m.steps.length} step${m.steps.length === 1 ? "" : "s"}` +
    (running ? ` · ${running} running` : "");
  head.append(count);
  head.onclick = () => {
    ui.stepsOpen = !ui.stepsOpen;
    messages(false);
  };
  const hiddenCount = Math.max(0, m.steps.length - STEPS_VISIBLE);
  const bar = document.createElement("div");
  bar.className = "steps-bar";
  bar.append(head);
  const starts = m.steps.map((s) => Number(s.at)).filter(Number.isFinite);
  const startAt = starts.length ? Math.min(...starts) : m.at;
  const ends = m.steps.map((s) => Number(s.endedAt || s.at)).filter(Number.isFinite);
  const endAt = ends.length ? Math.max(...ends) : 0;
  if (startAt && (running || endAt > startAt)) {
    const total = document.createElement("span");
    total.className = "steps-total";
    total.title = "Total task time";
    total.dataset.start = startAt;
    if (!running && endAt) total.dataset.end = endAt;
    totalClock(total, Date.now());
    bar.append(total);
  }
  if (ui.stepsOpen && hiddenCount) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "steps-more";
    more.textContent = ui.olderOpen
      ? "Hide earlier steps"
      : `Show ${hiddenCount} earlier step${hiddenCount === 1 ? "" : "s"}`;
    more.onclick = () => {
      ui.olderOpen = !ui.olderOpen;
      messages(false);
    };
    bar.append(more);
  }
  wrap.append(bar);
  if (ui.stepsOpen) {
    const list = document.createElement("div");
    list.className = "step-list";
    const offset = hiddenCount && !ui.olderOpen ? hiddenCount : 0;
    m.steps.slice(offset).forEach((step, i) => {
      const index = offset + i;
      const item = document.createElement("div");
      item.className = "step-item";
      const row = document.createElement("div");
      const detail = stepDetail(step);
      row.className = `step ${step.status}` + (detail ? " has-detail" : "");
      const mark = document.createElement("span");
      mark.className = "step-mark";
      mark.textContent =
        step.status === "running"
          ? "●"
          : step.status === "done"
            ? "✓"
            : step.status === "error"
              ? "✕"
              : "■";
      row.append(mark);
      if (step.name) {
        const kind = document.createElement("span");
        kind.className = "step-kind";
        kind.textContent = step.name;
        row.append(kind);
      }
      const label = document.createElement("span");
      label.className = "step-label";
      label.textContent = step.label || step.kind || "";
      label.dir = "auto";
      label.title = label.textContent;
      row.append(label);
      if (step.status === "running" && step.at) {
        const time = document.createElement("span");
        time.className = "step-time";
        time.dataset.start = step.at;
        if (step.retryAt) time.dataset.retryAt = step.retryAt;
        stepClock(time, Date.now());
        row.append(time);
      } else if (step.endedAt && step.at) {
        const time = document.createElement("span");
        time.className = "step-time";
        time.textContent = ((step.endedAt - step.at) / 1000).toFixed(1) + "s";
        row.append(time);
      }
      if (detail) {
        const caret = document.createElement("span");
        caret.className = "step-caret";
        caret.textContent = ui.openStep === index ? "▾" : "▸";
        row.append(caret);
        row.onclick = () => {
          ui.openStep = ui.openStep === index ? -1 : index;
          messages(false);
        };
      }
      item.append(row);
      if (detail && ui.openStep === index) {
        const pre = document.createElement("pre");
        pre.className = "step-detail";
        pre.dir = "ltr";
        pre.textContent = detail;
        item.append(pre);
      }
      list.append(item);
    });
    wrap.append(list);
  }
  return wrap;
}
let railChat;
let previewIndex = -1;
let previewChat;
let previewHideTimer = null;
function turnGroups() {
  const groups = [];
  const list = current?.messages || [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (m.role === "user" || !groups.length)
      groups.push({ start: i, user: m.role === "user" ? m : null, assistant: null });
    const group = groups[groups.length - 1];
    if (m.role === "user" && !group.user) group.user = m;
    if (m.role === "assistant") group.assistant = m;
  }
  return groups;
}
function highlightTurn(index) {
  const rail = $("timeline");
  rail.toggleAttribute("data-preview", index >= 0);
  for (const tick of rail.querySelectorAll("[data-distance]")) delete tick.dataset.distance;
  if (index < 0) return;
  for (let d = -3; d <= 3; d++) {
    const tick = rail.children[index + d];
    if (tick) tick.dataset.distance = Math.abs(d);
  }
}
function hideTurnPreview() {
  highlightTurn(-1);
  clearTimeout(previewHideTimer);
  previewHideTimer = null;
  previewIndex = -1;
  previewChat = undefined;
  const card = $("turn-preview");
  if (card) {
    card.hidden = true;
    card.replaceChildren();
  }
}
function scheduleHidePreview() {
  clearTimeout(previewHideTimer);
  previewHideTimer = setTimeout(hideTurnPreview, 180);
}
function updateTimelineActive() {
  const rail = $("timeline");
  if (!rail) return;
  const ticks = [...rail.children];
  if (!ticks.length) return;
  const area = $("messages");
  const areaTop = area.getBoundingClientRect().top;
  const threshold = areaTop + Math.min(area.clientHeight * 0.35, 180);
  let active = 0, end = ticks.length;
  while (active + 1 < end) {
    const mid = Math.floor((active + end) / 2);
    const el = area.children[Number(ticks[mid].dataset.start)];
    if (el && el.getBoundingClientRect().top <= threshold) active = mid;
    else end = mid;
  }
  if (area.scrollHeight - area.scrollTop - area.clientHeight < 6)
    active = ticks.length - 1;
  const tick = ticks[active];
  const previous = rail.querySelector(".active");
  if (previous !== tick) {
    previous?.classList.remove("active");
    previous?.removeAttribute("aria-current");
    tick.classList.add("active");
    tick.setAttribute("aria-current", "true");
    if (previewIndex < 0 && rail.scrollHeight > rail.clientHeight)
      rail.scrollTop = tick.offsetTop - rail.clientHeight / 2;
  }
}
function scrollToTurn(group) {
  if (!group) return;
  const area = $("messages");
  const el = area.querySelector('.message[data-msg="' + group.start + '"]');
  if (!el) return;
  const top =
    el.getBoundingClientRect().top -
    area.getBoundingClientRect().top +
    area.scrollTop -
    18;
  area.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
}
function showTurnPreview(index) {
  clearTimeout(previewHideTimer);
  previewHideTimer = null;
  const groups = turnGroups();
  const group = groups[index];
  const card = $("turn-preview");
  if (!group || !card) {
    hideTurnPreview();
    return;
  }
  highlightTurn(index);
  previewIndex = index;
  previewChat = current;
  const target = group.user || group.assistant;
  card.replaceChildren();
  card.dir = "ltr";
  card.onclick = () => {scrollToTurn(group); hideTurnPreview()};
  const head = document.createElement("div");
  head.className = "preview-head";
  const userText = document.createElement("div");
  userText.className = "preview-user";
  userText.dir = "auto";
  userText.textContent = group.user
    ? group.user.text || (group.user.images?.length ? "Image" : "")
    : "";
  const bookmark = document.createElement("button");
  bookmark.type = "button";
  bookmark.className = "preview-bookmark" + (target?.bookmarked ? " saved" : "");
  bookmark.title = target?.bookmarked ? "Remove bookmark" : "Bookmark this turn";
  bookmark.setAttribute(
    "aria-label",
    target?.bookmarked ? "Remove bookmark" : "Bookmark this turn",
  );
  bookmark.append(icon(target?.bookmarked ? "bookmark-fill" : "bookmark"));
  bookmark.onclick = (e) => {
    e.stopPropagation();
    if (!target) return;
    if (target.bookmarked) delete target.bookmarked;
    else target.bookmarked = true;
    save();
    renderTimeline();
    showTurnPreview(index);
  };
  head.append(userText, bookmark);
  const assistant = document.createElement("div");
  assistant.className = "preview-assistant";
  assistant.dir = "auto";
  const body = (group.assistant?.text || "").trim();
  if (body) assistant.textContent = body.slice(0, 700);
  else if (group.assistant) {
    assistant.classList.add("preview-empty");
    assistant.textContent = running && current === running ? "Working…" : "No response yet";
  }
  if (!group.user) userText.textContent = current?.title || "Conversation";
  card.append(head);
  if (body || group.assistant) card.append(assistant);
  card.hidden = false;
  const tick = $("timeline").children[index];
  const workspace = $("workspace");
  if (tick && workspace) {
    const tickRect = tick.getBoundingClientRect();
    const areaRect = workspace.getBoundingClientRect();
    const cardHeight = card.offsetHeight;
    let top = tickRect.top - areaRect.top + tickRect.height / 2 - cardHeight / 2;
    top = Math.max(12, Math.min(areaRect.height - cardHeight - 12, top));
    card.style.top = top + "px";
  }
}
function syncTimelineHeight() {
  const rail = $("timeline"), area = $("messages"), workspace = $("workspace");
  if (!rail || !area || !workspace) return;
  const areaRect = area.getBoundingClientRect();
  const workspaceRect = workspace.getBoundingClientRect();
  const top = Math.max(0, areaRect.top - workspaceRect.top + 52);
  rail.style.top = top + "px";
  rail.style.maxHeight = Math.max(0, areaRect.height - (top - (areaRect.top - workspaceRect.top)) - 20) + "px";
}
function renderTimeline() {
  const rail = $("timeline");
  if (!rail) return;
  syncTimelineHeight();
  const groups = turnGroups();
  if (!current?.messages?.length) {
    rail.replaceChildren();
    rail.dataset.sig = "";
    hideTurnPreview();
    return;
  }
  const sig = groups
    .map((g) => g.start + (g.user?.bookmarked || g.assistant?.bookmarked ? "b" : ""))
    .join("|");
  if (rail.dataset.sig === sig && railChat === current) {
    updateTimelineActive();
    if (previewChat && previewChat !== current) hideTurnPreview();
    return;
  }
  railChat = current;
  rail.dataset.sig = sig;
  rail.replaceChildren();

  groups.forEach((group, index) => {
    const tick = document.createElement("button");
    tick.type = "button";
    tick.className = "timeline-tick";
    tick.dataset.index = index;
    tick.dataset.start = group.start;

    if (group.user?.bookmarked || group.assistant?.bookmarked)
      tick.classList.add("bookmarked");
    const label = (group.user?.text || current.title || "Message").trim();

    tick.setAttribute("aria-label", "Go to: " + label.slice(0, 80));
    tick.append(document.createElement("i"));
    tick.onmouseenter = () => showTurnPreview(index);
    tick.onfocus = () => showTurnPreview(index);
    tick.onkeydown = (event) => {
      if (event.key === "Escape") return hideTurnPreview();
      const direction = { ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (!direction) return;
      event.preventDefault();
      rail.children[index + direction]?.focus();
    };
    tick.onclick = () => {
      scrollToTurn(group);
      showTurnPreview(index);
    };
    rail.append(tick);
  });
  updateTimelineActive();
  if (previewChat && previewChat !== current) hideTurnPreview();
  if (previewIndex >= 0 && previewIndex < groups.length && !$("turn-preview").hidden)
    showTurnPreview(previewIndex);
}
let progressEnabled = localStorage.getItem("progressUpdates") !== "0";
let progressGeneration = 0;
const pendingReports = new WeakSet();
async function updateTaskProgress(now = Date.now()) {
  const chat = running;
  if (!progressEnabled || !chat || pendingReports.has(chat)) return;
  const generation = progressGeneration;
  const report = taskProgress(chat, now);
  if (!report) return;
  const reply = chat.messages.at(-1);
  pendingReports.add(chat);
  try {
    const text = await api.summarizeProgress({
      model: reply.model || statusModel || chat.model, context: report.context,
    }).catch(() => null);
    if (generation !== progressGeneration || chat !== running || chat.messages.at(-1) !== reply || reply.at) return;
    reply.progressCheckedAt = now;
    if (!text) return;
    reply.progress = { at: now, text };
    if (current === chat) messages(false);
    scheduleSave();
  } finally {
    pendingReports.delete(chat);
  }
}
function textDirection(text) {
  const words = String(text || "").match(/[\p{L}\p{M}\u200c]+/gu) || [];
  let rtl = 0;
  let ltr = 0;
  for (const word of words) {
    if (/[\u0590-\u08ff\uFB1D-\uFDFF\uFE70-\uFEFF]/u.test(word)) rtl++;
    else if (/[A-Za-z\u00C0-\u024F\u0370-\u058F]/u.test(word)) ltr++;
  }
  return rtl > ltr ? "rtl" : ltr > rtl ? "ltr" : "auto";
}
function titleFromMessage(text) {
  const line = String(text || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
  if (!line) return "";
  const clean = line.replace(/\s+/g, " ");
  if (clean.length <= 80) return clean;
  let cut = clean.slice(0, 79);
  const space = cut.lastIndexOf(" ");
  if (space > 40) cut = cut.slice(0, space);
  return cut.replace(/[ ,;:-]+$/, "") + "…";
}
function syncBoxDir() {
  box.dir = textDirection(box.value);
}
box.addEventListener("input", syncBoxDir);
syncBoxDir();
setInterval(updateTaskProgress,1000);
const messageViews = new WeakMap();
const attachmentIds = new WeakMap();
let attachmentSequence = 0;
function attachmentId(a) {
  if (!a || typeof a !== "object") return 0;
  let id = attachmentIds.get(a);
  if (!id) attachmentIds.set(a, (id = ++attachmentSequence));
  return id;
}
function messageSignature(m, index, list) {
  if (!m) return "";
  if (m.role === "user") {
    const at = m.at || list[index + 1]?.at || "";
    return JSON.stringify([
      "user",
      index,
      m.text || "",
      m.queued ? 1 : 0,
      m.bookmarked ? 1 : 0,
      editingIndex === index,
      at,
      (m.images || []).map((a) =>
        a
          ? [
              attachmentId(a),
              a.name || "",
              a.type || "",
              a.path || "",
              a.data ? a.data.length : 0,
              a.src ? a.src.length : 0,
            ]
          : 0,
      ),
    ]);
  }
  const ui = uiFor(m);
  const showProgress =
    progressEnabled &&
    m.progress &&
    running === current &&
    m === list.at(-1) &&
    !m.at;
  return JSON.stringify([
    "assistant",
    index,
    m.text || "",
    m.at || 0,
    m.model || "",
    m.effort || "",
    m.bookmarked ? 1 : 0,
    m.taskUsage || 0,
    showProgress ? m.progress.text || "" : "",
    (m.steps || []).map((step) => [
      step.name || "",
      step.kind || "",
      step.status || "",
      step.label || "",
      step.command || "",
      step.output || "",
      step.result || "",
      step.at || 0,
      step.endedAt || 0,
      step.retryAt || 0,
    ]),
    ui.stepsOpen,
    ui.openStep,
    ui.olderOpen,
  ]);
}
function syncMessageNodes(area, nodes) {
  let cursor = area.firstElementChild;
  for (const node of nodes) {
    if (cursor === node) {
      cursor = cursor.nextElementSibling;
      continue;
    }
    area.insertBefore(node, cursor);
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
}
function renderMessage(m, index, list) {
  const el = document.createElement("div");
  el.className = "message " + m.role;
  el.dir = m.role === "user" && m.text ? textDirection(m.text) : "auto";
  el.dataset.msg = index;
  if (m.role === "user") {
    const bubble = document.createElement("div");
    bubble.className = "user-bubble";
    if (m.images?.length) {
      const pics = document.createElement("div");
      pics.className = "message-images";
      for (const a of m.images) pics.append(attachmentNode(a));
      bubble.append(pics);
    }
    if (m.text) bubble.append(document.createTextNode(m.text));
    el.append(bubble);
    if (editingIndex === index) {
      const editor = document.createElement("div");
      editor.className = "edit-box";
      const input = document.createElement("textarea");
      input.className = "edit-input";
      input.dir = textDirection(m.text);
      input.value = m.text || "";
      input.addEventListener("input", () => {
        input.dir = textDirection(input.value);
      });
      input.setAttribute("aria-label", "Edit message");
      const actions = document.createElement("div");
      actions.className = "edit-actions";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.onclick = () => {
        editingIndex = -1;
        messages();
      };
      const save = document.createElement("button");
      save.type = "button";
      save.className = "save";
      save.textContent = "Save & send";
      save.onclick = () => commitEdit(index, input.value, m);
      actions.append(cancel, save);
      editor.append(input, actions);
      el.append(editor);
      requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
    } else {
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.dir = "ltr";
      const at = m.at || list[index + 1]?.at;
      if (at) {
        const time = document.createElement("time");
        time.dateTime = new Date(at).toISOString();
        time.textContent = formatTime(at);
        time.title = new Date(at).toLocaleString();
        meta.append(time);
      }
      const copy = document.createElement("button");
      copy.className = "copy";
      copy.type = "button";
      copy.title = "Copy message";
      copy.setAttribute("aria-label", "Copy message");
      copy.append(icon("copy"));
      copy.onclick = () => {
        navigator.clipboard
          .writeText(m.text || "")
          .then(() => status("Copied message"))
          .catch((e) => status(e.message));
      };
      meta.append(copy, bookmarkButton(m));
      if (!m.queued) {
        const edit = document.createElement("button");
        edit.className = "edit";
        edit.type = "button";
        edit.title = "Edit from here";
        edit.setAttribute("aria-label", "Edit from here");
        edit.append(icon("square-pen"));
        edit.onclick = () => {
          suggestion.clear();
          editingIndex = index;
          messages();
        };
        meta.append(edit);
        const rewind = document.createElement("button");
        rewind.className = "rewind";
        rewind.type = "button";
        rewind.title = "Rewind chat to here (files are not changed)";
        rewind.setAttribute("aria-label", "Rewind chat to here");
        rewind.append(icon("undo-2"));
        rewind.onclick = () => rewindTo(index);
        meta.append(rewind);
      }
      el.append(meta);
    }
  } else {
    const body = document.createElement("div");
    body.className = "body";
    for (const part of m.text.split(
      /(`{3}[\s\S]*?`{3}|`[^`\n]+`|\*\*[^*]+\*\*|!\[[^\]]*\]\([^)]+\))/g,
    )) {
      if (part.startsWith("![") && part.endsWith(")")) {
        const image = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(part);
        if (image) {
          body.append(imageNode(image[1], image[2]));
          continue;
        }
      }
      const n = part.startsWith("```")
        ? 3
        : part.startsWith("**")
          ? 2
          : part.startsWith("`")
            ? 1
            : 0;
      if (n && part.length >= 2 * n && part.endsWith(part.slice(0, n))) {
        const child = document.createElement(
          ["", "code", "strong", "pre"][n],
        );
        child.textContent = part.slice(n, -n);
        body.append(child);
      } else body.append(part);
    }
    el.append(body);
    if (m.steps?.length) el.append(renderSteps(m));
    if (progressEnabled && m.progress && running === current && m === list.at(-1) && !m.at) {
      const note = document.createElement("div");
      note.className = "progress-note";
      note.setAttribute("role", "status");
      note.dir = "auto";
      note.textContent = m.progress.text;
      el.append(note);
    }
    if (m.text || m.at) {
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.dir = "ltr";
      const copy = document.createElement("button");
      copy.className = "copy";
      copy.title = "Copy response";
      copy.setAttribute("aria-label", "Copy response");
      copy.append(icon("copy"));
      copy.onclick = () => {
        navigator.clipboard
          .writeText(m.text)
          .then(() => status("Copied response"))
          .catch((e) => status(e.message));
      };
      meta.append(copy, bookmarkButton(m));
      if (m.at) {
        const time = document.createElement("time");
        time.dateTime = new Date(m.at).toISOString();
        time.textContent = formatTime(m.at);
        time.title = new Date(m.at).toLocaleString();
        meta.append(time);
        if (m.taskUsage) meta.append(taskUsageNote(m.taskUsage));
      }
      if (m.model) {
        const model = document.createElement("span");
        model.className = "task-model";
        model.dir = "ltr";
        const effort = m.effort ? effortLabels[m.effort] || m.effort : "";
        model.textContent = [m.model, effort].filter(Boolean).join(" · ");
        model.title = "Model: " + m.model + (effort ? " · Effort: " + effort : "");
        meta.append(model);
      }
      el.append(meta);
    }
  }
  return el;
}
function messages(force) {
  const area = $("messages");
  const previousTop = area.scrollTop;
  const near = area.scrollHeight - area.scrollTop - area.clientHeight < 70;
  const list = current?.messages || [];
  let anchor = null;
  if (!force && !near) {
    const areaTop = area.getBoundingClientRect().top;
    for (const el of area.children) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom > areaTop) {
        anchor = {
          index: el.dataset.msg,
          offset: rect.top - areaTop + previousTop,
        };
        break;
      }
    }
  }
  const nodes = [];
  for (const [index, m] of list.entries()) {
    const sig = messageSignature(m, index, list);
    const view = messageViews.get(m);
    let el;
    if (view && view.sig === sig && view.index === index) {
      el = view.el;
    } else {
      el = renderMessage(m, index, list);
      messageViews.set(m, { sig, el, index });
    }
    nodes.push(el);
  }
  syncMessageNodes(area, nodes);
  if (force || near) area.scrollTop = area.scrollHeight;
  else {
    let top = previousTop;
    if (anchor) {
      const el = area.querySelector('.message[data-msg="' + anchor.index + '"]');
      if (el) {
        const areaTop = area.getBoundingClientRect().top;
        const offset = el.getBoundingClientRect().top - areaTop + area.scrollTop;
        top += offset - anchor.offset;
      }
    }
    area.scrollTop = Math.max(
      0,
      Math.min(top, Math.max(0, area.scrollHeight - area.clientHeight)),
    );
  }
  updateScrollBottom();
  requestAnimationFrame(updateTimelineActive);
}
function updateScrollBottom() {
  const area = $("messages");
  const gap = area.scrollHeight - area.scrollTop - area.clientHeight;
  $("scroll-bottom").hidden = gap <= 48;
}
function rewindContext(c, index) {
  const userMessages = c.messages
    .filter((m) => m.role === "user" && !m.queued)
    .map((m) => ({ text: m.text || "" }));
  const target = c.messages
    .slice(0, index)
    .filter((m) => m.role === "user" && !m.queued).length;
  return { userMessages, target };
}
async function rewindTo(index) {
  const c = current;
  if (!c) return;
  if (!c.session) return status("Session is still starting…");
  if (running) return status("Agent is busy");
  if (
    !confirm(
      "Rewind the chat to before this message? This message and everything after it will be removed. Files are not changed.",
    )
  )
    return;
  const { userMessages, target } = rewindContext(c, index);
  try {
    await api.rewind({
      session: c.session,
      cwd: c.cwd,
      n: target,
      userMessages,
      target,
      what: "conversation",
    });
    suggestion.clear();
    c.messages.length = index;
    editingIndex = -1;
    save();
    messages();
    status(index ? "Rewound to before this message" : "Rewound to the start of the chat");
  } catch (e) {
    status(e.message || "Could not rewind the chat");
  }
}
async function commitEdit(index, value, original) {
  const text = value.trim();
  if (!text && !original.images?.length) return status("Message is empty");
  if (running) return status("Wait for the current reply to finish");
  const c = current;
  if (!c?.session) return status("Session is still starting…");
  const { userMessages, target } = rewindContext(c, index);
  try {
    await api.rewind({
      session: c.session,
      cwd: c.cwd,
      n: target,
      userMessages,
      target,
      what: "conversation",
    });
    editingIndex = -1;
    c.messages.length = index;
    save();
    box.value = text;
    syncBoxDir();
    attachments = (original.images || []).map((a) => ({ ...a }));
    renderAttachments();
    resize();
    await send(false);
  } catch (e) {
    editingIndex = index;
    status(e.message || "Could not edit this message");
    messages();
  }
}
async function send(mode) {
  suggestion.clear();
  closeSkills();
  if (running) {
    if (!mode) return api.stop();
    if (current !== running) await reconcileRunning();
    if (running) {
      if (current !== running)
        return status("Agent is busy in another chat");
      if (!choices.some((m) => m.id === picker.value))
      return status("Select an available OpenCode Go model");
    const prompt = box.value.trim();
    if (!prompt && !attachments.length) return;
    const c = running;
    if (!c.session) return status("Session is still starting…");
    c.model = picker.value;
    rememberEffort(c);
    save();
    const outgoing = attachments;
    addAttachmentSources(c, outgoing);
    const key = (prompt || "(see the attachment)") + "\0" + mode;
    if (outgoing.length) localPending.set(key, outgoing);
    box.value = "";
    syncBoxDir();
    attachments = [];
    resize();
    renderAttachments();
    saveDraft(c);
    try {
      await api.send({
        cwd: c.cwd,
        prompt,
        session: c.session,
        model: picker.value,
        effort: effortPicker.value,
        mode,
        images: serializeAttachments(outgoing),
        files: serializeFiles(outgoing),
      });
    } catch (e) {
      if (outgoing.length) localPending.delete(key);
      if (!box.value) {
        box.value = prompt;
        syncBoxDir();
        resize();
      }
      if (!attachments.length && outgoing.length) {
        attachments = outgoing;
        renderAttachments();
      }
      scheduleDraftSave();
      status(e.message);
    }
      return;
    }
  }
  if (!choices.some((m) => m.id === picker.value))
    return status("Select an available OpenCode Go model");
  const prompt = box.value.trim();
  if (!prompt && !attachments.length) return;
  const outgoing = attachments;
  if (!current) {
    await create();
    if (current) {
      drafts.delete("new");
      persistDrafts();
    }
  }
  if (!current || running) return;
  const c = (running = current);
  addAttachmentSources(c, outgoing);
  c.model = picker.value;
  statusModel = c.model === "auto" ? "" : c.model;
  statusEffort = c.model === "auto" ? "" : effortPicker.value;
  rememberEffort(c);
  box.value = "";
  syncBoxDir();
  attachments = [];
  resize();
  renderAttachments();
  saveDraft(c);
  if (!c.messages.length && c.title === "New chat") {
    c.awaitingTitle = true;
    const title = titleFromMessage(prompt);
    if (title) c.title = title;
  }
  const userMessage = { role: "user", text: prompt, at: Date.now() };
  if (outgoing.length) userMessage.images = outgoing;
  c.messages.push(userMessage, {
    role: "assistant",
    text: "",
    ...(c.model !== "auto" ? { model: c.model, effort: statusEffort } : {}),
  });
  startTaskUsage(c);
  phase(activeReply(c), "waiting", "Waiting");
  waiting.set(c, []);
  delete c.queue;
  chats = [c, ...chats.filter((t) => t !== c)];
  draw();
  await save();
  try {
    const res = await api.send({
      cwd: c.cwd,
      prompt,
      session: c.session,
      model: c.model,
      effort: c.efforts?.[c.model] || "",
      mode: "steer",
      images: serializeAttachments(outgoing),
      files: serializeFiles(outgoing),
    });
    if (res.session && !c.session) {
      c.session = res.session;
      save();
    }
  } catch (e) {
    eventReceived({ type: "end", error: e.message });
  }
}
async function resumeChatQueue(chat, items) {
  if (running || !chat?.session || !items?.length) return;
  const first = items[0];
  const rest = items.slice(1);
  const outgoing = cleanQueueImages(first.images);
  const model = chat.model || defaultModel;
  const effort =
    chat.efforts?.[model] || localStorage.getItem("effort:" + model) || "";
  for (const item of rest) {
    if (!item.images?.length) continue;
    const key = (item.text || "(see the attachment)") + "\0" + (item.mode || "steer");
    localPending.set(key, item.images);
  }
  addAttachmentSources(chat, outgoing);
  const before = chat.messages.length;
  running = chat;
  statusModel = model === "auto" ? "" : model;
  statusEffort = model === "auto" ? "" : effort;
  if (!chat.messages.length && chat.title === "New chat") {
    chat.awaitingTitle = true;
    const title = titleFromMessage(first.text || "");
    if (title) chat.title = title;
  }
  const userMessage = { role: "user", text: first.text || "", at: Date.now() };
  if (outgoing.length) userMessage.images = outgoing;
  chat.messages.push(userMessage, {
    role: "assistant",
    text: "",
    ...(model !== "auto" ? { model, effort } : {}),
  });
  startTaskUsage(chat);
  phase(activeReply(chat), "waiting", "Waiting");
  waiting.set(chat, rest);
  persistQueue(chat);
  draw();
  try {
    const res = await api.send({
      cwd: chat.cwd,
      prompt: first.text || "",
      session: chat.session,
      model,
      effort,
      mode: "steer",
      images: serializeAttachments(outgoing),
      files: serializeFiles(outgoing),
    });
    if (res.session && !chat.session) {
      chat.session = res.session;
      save();
    }
  } catch (e) {
    chat.messages.length = before;
    running = null;
    statusModel = "";
    statusEffort = "";
    waiting.set(chat, items);
    persistQueue(chat);
    draw();
    status(e.message);
    return;
  }
  for (let i = 0; i < rest.length; i++) {
    const item = rest[i];
    const pics = cleanQueueImages(item.images);
    const mode = item.mode === "queue" ? "queue" : "steer";
    const key = (item.text || "(see the attachment)") + "\0" + mode;
    try {
      await api.send({
        cwd: chat.cwd,
        prompt: item.text || "",
        session: chat.session,
        model,
        effort,
        mode,
        images: serializeAttachments(pics),
        files: serializeFiles(pics),
      });
    } catch (e) {
      if (pics.length) localPending.delete(key);
      status(e.message);
      break;
    }
  }
}
function resumeQueuedChats() {
  if (running || !modelsReady) return;
  const chat = chats.find(
    (c) =>
      !c.archived &&
      c.session &&
      Array.isArray(waiting.get(c)) &&
      waiting.get(c).length,
  );
  if (chat) resumeChatQueue(chat, waiting.get(chat).slice());
}
function findChat(session) {
  return (session && chats.find((c) => c.session === session)) || running;
}
async function reconcileRunning() {
  if (!running) return null;
  try {
    const state = await api.agentState();
    if (state?.busy) {
      const owner = state.activeSession && chats.find((c) => c.session === state.activeSession);
      if (owner && owner !== running) {
        running = owner;
        draw();
      }
      return running;
    }
  } catch {
    return running;
  }
  const stale = running;
  running = null;
  statusModel = "";
  statusEffort = "";
  closeSteps(activeReply(stale), null, "done");
  clearPendingSteers(stale);
  save();
  draw();
  refreshChanges(stale);
  setTimeout(resumeQueuedChats, 0);
  return null;
}
// Keep account snapshots out of the saved conversation.
const usageStarts = new WeakMap();
function startTaskUsage(chat) {
  usageStarts.set(chat, { baseline: api.usage().catch(() => null), charges: [] });
}
async function finishTaskUsage(chat, reply) {
  const tracking = usageStarts.get(chat);
  if (!tracking) return;
  const { baseline, charges } = tracking;
  const direct = planUsage(charges);
  if (direct) reply.taskUsage = direct;
  usageStarts.delete(chat);
  const [before, after] = await Promise.all([baseline, api.usage().catch(() => null)]);
  if (after?.at > usageAt) {
    usageAt = after.at;
    renderUsage(after);
  }
  if (!chat.messages.includes(reply)) return;
  if (direct) return;
  reply.taskUsage = quotaChange(before, after);
  scheduleSave();
  if (chat === current) messages(false);
}
function activeReply(chat) {
  let reply = chat.messages.at(-1);
  if (!reply || reply.role !== "assistant") {
    const user = [...chat.messages].reverse().find((m) => m.role === "user");
    const model = user?.model || (chat.model && chat.model !== "auto" ? chat.model : "");
    const effort = user?.effort || (model ? chat.efforts?.[model] || "" : "");
    reply = { role: "assistant", text: "", ...(model ? { model, ...(effort ? { effort } : {}) } : {}) };
    chat.messages.push(reply);
  }
  return reply;
}
function eventReceived(e) {
  if (!e || typeof e !== "object") return;
  if (e.type === "title") {
    const chat = e.session && chats.find(item => item.session === e.session);
    const title = typeof e.title === "string" ? e.title.trim() : "";
    if (!chat?.awaitingTitle || !title) return;
    chat.title = title;
    delete chat.awaitingTitle;
    save();
    if (!document.querySelector(".thread-rename")) sidebar();
    if (chat === current) $("title").textContent = title;
    return;
  }
  if (e.type === "session") {
    const target = running || current;
    if (target && e.id) {
      target.session = e.id;
      save();
      if (target === current) refreshChatStats();
    }
    return;
  }
  if (e.type === "end") {
    if (running) {
      closeSteps(activeReply(running), null, "error");
      if (e.error) activeReply(running).text += "\n" + e.error;
      const failed = activeReply(running);
      failed.at ||= Date.now();
      finishTaskUsage(running, failed);
      if (current !== running) markUnread(running);
      clearPendingSteers(running);
      running = null;
      statusModel = "";
    statusEffort = "";
      save();
      draw();
      refreshChanges();
      setTimeout(resumeQueuedChats, 0);
    } else if (e.error) status(e.error);
    return;
  }
  const c = findChat(e.session);
  if (!c) return;
  if (e.type === "go_charge") {
    usageStarts.get(c)?.charges.push({ source: e.source, listCost: e.listCost, limit: e.limit });
    return;
  }
  if(e.type==="routed"){
    if (c === running) {
      statusModel = e.model || "";
      statusEffort = e.effort || "";
    }
    if (current === c) renderStatusModel();
    const reply=activeReply(c)
    if (e.model) reply.model = e.model;
    if (e.effort) reply.effort = e.effort;
    const label=[e.fallback?"Auto (fallback)":"Auto · Jev", e.model,e.effort].filter(Boolean).join(" · ")
    closeSteps(reply,["waiting"])
    addStep(reply,{kind:"route",label,status:"done",endedAt:Date.now()})
    if(current===c)messages(false)
    return
  }
  const activity = [
    "model_call",
    "reasoning",
    "text",
    "tool_start",
    "tool_end",
    "turn_end",
    "idle",
  ].includes(e.type);
  if (current === c) {
    if (c.unread) {
      delete c.unread;
      scheduleSave();
      updateThreadStatus(c);
    }
  } else if (activity) markUnread(c);
  switch (e.type) {
    case "model_call":
      if (e.model) {
        const reply = activeReply(c);
        reply.model = e.model;
        reply.effort = e.effort || "";
        if (c === running) {
          statusModel = reply.model;
          statusEffort = reply.effort;
          if (current === c) renderStatusModel();
        }
      }
      phase(activeReply(c), "waiting", "Waiting");
      break;
    case "reasoning":
      if (!phase(activeReply(c), "thinking", "Thinking")) return;
      break;
    case "text": {
      const reply = activeReply(c);
      phase(reply, "writing", "Writing response");
      reply.text += e.delta;
      break;
    }
    case "tool_start": {
      const reply = activeReply(c);
      closeSteps(reply, phases);
      const args = e.args && typeof e.args === "object" ? e.args : {};
      const command = typeof args.command === "string" ? args.command : "";
      const description =
        typeof args.description === "string" ? args.description.trim() : "";
      let label =
        description ||
        (command
          ? (command.split("\n").find((line) => line.trim()) || "").trim()
          : "") ||
        e.name ||
        "tool";
      if (label.length > 140) label = label.slice(0, 137) + "…";
      let detail = command;
      if (!detail && Object.keys(args).length)
        detail = JSON.stringify(args, null, 2);
      addStep(reply, {
        kind: "tool",
        name: e.name || "tool",
        label,
        description,
        command: (detail || "").slice(0, 4000),
        source: sourceFromToolEvent(e),
      });
      break;
    }
    case "tool_output": {
      const reply = activeReply(c);
      const step = [...stepsFor(reply)]
        .reverse()
        .find((s) => s.kind === "tool" && s.status === "running");
      if (step)
        step.output = ((step.output || "") + (e.delta || "")).slice(-8000);
      return;
    }
    case "tool_end": {
      const reply = activeReply(c);
      const steps = stepsFor(reply);
      const step =
        [...steps]
          .reverse()
          .find(
            (s) =>
              s.kind === "tool" &&
              s.status === "running" &&
              (!e.name || s.name === e.name),
          ) ||
        [...steps].reverse().find((s) => s.kind === "tool" && s.status === "running");
      if (step) {
        step.status = e.ok === false ? "error" : "done";
        if (step.source && step.status === "done") addSource(c, step.source);
        delete step.source;
        step.endedAt = Date.now();
        if (typeof e.output === "string" && e.output) {
          step.output = e.output.length > 8000 ? e.output.slice(0,4000) + "\n…\n" + e.output.slice(-4000) : e.output;
          step.finalOutput = true;
        }
        if (typeof e.status === "string" && e.status) step.result = e.status;
      }
      break;
    }
    case "retry": {
      const code = e.status ? " · HTTP " + e.status : "";
      const attempt = e.attempt ? " #" + e.attempt : "";
      phase(activeReply(c), "retry", "Retrying" + attempt + code, {
        retryAt: Date.now() + 1000 * (Number(e.wait_s) || 0),
        result: e.reason || e.message || "",
      });
      break;
    }
    case "retry_end":
      phase(activeReply(c), "waiting", "Waiting");
      break;
    case "compaction_start": {
      closeSteps(activeReply(c), phases);
      addStep(activeReply(c), { kind: "compaction", label: "Compacting context" });
      break;
    }
    case "compaction":
    case "compaction_failed": {
      const reply = activeReply(c);
      const step = [...stepsFor(reply)]
        .reverse()
        .find((s) => s.kind === "compaction" && s.status === "running");
      if (step) {
        step.status = e.type === "compaction" ? "done" : "error";
        step.endedAt = Date.now();
        if (e.note) {
          step.label = e.note;
          step.result = e.error || e.note;
        }
      }
      break;
    }
    case "user": {
      if (!usageStarts.has(c)) startTaskUsage(c);
      if (e.queue_id) markPromotedSteer(c, e.queue_id);
      const removed = dropWaiting(c, e);
      const files = Array.isArray(e.files) ? cleanAttachments(e.files) : [];
      const pendingIndex = c.messages.findIndex(
        (m) =>
          m.role === "user" &&
          (e.queue_id ? m.steerId === e.queue_id : m.steerPending && m.text === e.text),
      );
      if (pendingIndex >= 0) {
        const userMessage = c.messages[pendingIndex];
        userMessage.queued = !!e.queued;
        userMessage.at = Date.now();
        if (e.text) userMessage.text = e.text;
        if (e.model) userMessage.model = e.model;
        if (e.effort) userMessage.effort = e.effort;
        if (removed?.images?.length) userMessage.images = removed.images;
        else if (files.length && !userMessage.images?.length) userMessage.images = files;
        try {
          delete userMessage.steerPending;
        } catch {}
        if (current === c) {
          waitingExpanded = false;
          renderWaiting();
          messages(false);
          renderTimeline();
        }
        return;
      }
      const last = c.messages.at(-1);
      if (last && last.role === "assistant" && !last.text) c.messages.pop();
      const userMessage = { role: "user", text: e.text, queued: !!e.queued, at: Date.now() };
      if (e.model) userMessage.model = e.model;
      if (e.effort) userMessage.effort = e.effort;
      if (removed?.images?.length) userMessage.images = removed.images;
      else if (files.length) userMessage.images = files;
      c.messages.push(userMessage);
      if (current === c) {
        waitingExpanded = false;
        renderWaiting();
        messages(false);
        renderTimeline();
      }
      return;
    }
    case "turn_end": {
      const reply = activeReply(c);
      const ok = ["replied", "done", "success"].includes(e.status);
      const finishStatus = ok
        ? "done"
        : e.status === "interrupted"
          ? "stopped"
          : "error";
      closeSteps(reply, null, finishStatus);
      if (ok) {
        if (!reply.text && e.summary) reply.text = e.summary;
      } else if (e.status === "interrupted") {
        if (reply.text) reply.cut = true;
      } else {
        const note = e.summary || e.status || "";
        if (note) reply.text += (reply.text ? "\n" : "") + note;
      }
      reply.at = Date.now();
      finishTaskUsage(c, reply);
      const saved = save();
      if (ok && current === c) suggestion.stage(c, reply, saved);
      if (current === c) refreshChanges(c);
      break;
    }
    case "queue_changed":
      syncWaiting(c, e.state);
      return;
    case "unqueued":
      if (e.state) syncWaiting(c, e.state);
      else {
        dropWaiting(c, e);
        if (current === c) renderWaiting();
      }
      return;
    case "returned": {
      const texts = Array.isArray(e.texts) ? e.texts : [];
      if (texts.length) {
        const extra = texts.join("\n\n");
        box.value = box.value.trim() ? box.value + "\n\n" + extra : extra;
        syncBoxDir();
        resize();
        box.focus();
      }
      waiting.set(c, []);
      persistQueue(c);
      waitingExpanded = false;
      if (current === c) renderWaiting();
      status(
        texts.length
          ? "Queued messages were not sent; returned to the input"
          : "",
      );
      return;
    }
    case "idle": {
      if (e.state) syncWaiting(c, e.state);
      waiting.set(c, []);
      waitingExpanded = false;
      const dropped = clearPendingSteers(c);
      closeSteps(activeReply(c), null, "done");
      if (running === c) {
        running = null;
        statusModel = "";
    statusEffort = "";
        persistQueue(c);
        draw();
        refreshChanges(c);
      } else {
        persistQueue(c);
        if (current === c) {
          renderWaiting();
          if (dropped) messages(false);
        }
      }
      setTimeout(resumeQueuedChats, 0);
      suggestion.idle(c);
      return;
    }
  }
  if (e.type !== "turn_end") scheduleSave();
  if (current === c) messages(false);
}
window.addEventListener("beforeunload", () => saveDraft(current));
const suggestion = createSuggestion(box, $("suggestion-tab"), api.suggestNext,
  api.cancelSuggestion, (chat, reply) => current === chat && chat.messages.at(-1) === reply &&
    !box.value && !attachments.length && editingIndex < 0 && !editingQueued &&
    !pendingFor(chat).length && !chat.queue?.length, textDirection);
api.onEvent(eventReceived);
api.onDeepLink(openChatById);
api.version().then((v) => {
  $("app-version").textContent = "v" + v;
});
function resize() {
  box.style.height = "auto";
  box.style.height = box.scrollHeight + "px";
}
function closeSkills() {
  if (!skillMenu || skillMenu.hidden) return;
  skillMenu.hidden = true;
  skillMenu.replaceChildren();
  skillItems = [];
  skillRange = null;
  skillActive = 0;
  box.setAttribute("aria-expanded", "false");
  box.removeAttribute("aria-activedescendant");
}
function listSkills(cwd) {
  const key = typeof cwd === "string" ? cwd : "";
  const now = Date.now();
  const hit = skillCache.get(key);
  if (hit && (hit.pending || now - hit.at < 15000)) return hit.promise;
  const request = (typeof api.listSkills === "function" ? api.listSkills(key) : Promise.resolve([]))
    .then((list) =>
      Array.isArray(list)
        ? list
            .filter((s) => s && typeof s.name === "string" && s.name)
            .map((s) => ({
              name: s.name,
              description: typeof s.description === "string" ? s.description : "",
              scope: s.scope === "project" ? "project" : "user",
            }))
        : [],
    )
    .catch(() => []);
  const entry = { at: now, promise: request, pending: true };
  request.finally(() => {
    entry.pending = false;
    entry.at = Date.now();
  });
  skillCache.set(key, entry);
  return request;
}
function skillContext() {
  if (box.selectionStart !== box.selectionEnd || box.selectionStart == null) return null;
  const before = box.value.slice(0, box.selectionStart);
  const match = /(^|\s)\$([^\s$]*)$/.exec(before);
  if (!match) return null;
  return {
    start: match.index + match[1].length,
    end: box.selectionStart,
    query: match[2],
  };
}
function setSkillActive(index) {
  if (!skillItems.length) return;
  skillActive = (index + skillItems.length) % skillItems.length;
  const options = skillMenu.querySelectorAll(".skill-item");
  options.forEach((option, i) => option.setAttribute("aria-selected", i === skillActive ? "true" : "false"));
  const active = options[skillActive];
  if (active) {
    box.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  }
}
function skillIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("stroke-linecap", "round");
  for (const d of [
    "M12 3 4.5 7.5v9L12 21l7.5-4.5v-9L12 3Z",
    "m4.5 7.5 7.5 4.5 7.5-4.5",
    "M12 12v9",
  ]) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
function renderSkillMenu(items, query, ctx) {
  const q = String(query || "").trim().toLowerCase();
  const matches = (Array.isArray(items) ? items : [])
    .filter((s) => s && typeof s.name === "string" && s.name)
    .filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        String(s.description || "").toLowerCase().includes(q),
    )
    .sort(
      (a, b) =>
        Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 60);
  skillMenu.replaceChildren();
  skillItems = matches;
  skillRange = { ...ctx };
  skillActive = 0;
  if (!matches.length) {
    const empty = document.createElement("div");
    empty.className = "skill-empty";
    empty.textContent = items && items.length ? "No matching skills" : "No skills found";
    skillMenu.append(empty);
    box.removeAttribute("aria-activedescendant");
  } else {
    matches.forEach((skill, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "skill-item";
      option.id = "skill-option-" + index;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", index === 0 ? "true" : "false");
      option.dir = "ltr";
      option.title = skill.description || skill.name;
      const icon = document.createElement("span");
      icon.className = "skill-icon";
      icon.append(skillIcon());
      const name = document.createElement("span");
      name.className = "skill-name";
      name.textContent = skill.name;
      const desc = document.createElement("span");
      desc.className = "skill-desc";
      desc.textContent = skill.description || "Local skill";
      const source = document.createElement("span");
      source.className = "skill-source";
      source.textContent = "From " + (skill.scope === "project" ? "project" : "user");
      option.append(icon, name, desc, source);
      option.addEventListener("mousedown", (event) => {
        event.preventDefault();
        chooseSkill(index);
      });
      option.addEventListener("mouseenter", () => setSkillActive(index));
      skillMenu.append(option);
    });
    box.setAttribute("aria-activedescendant", "skill-option-0");
  }
  skillMenu.hidden = false;
  box.setAttribute("aria-expanded", "true");
}
function chooseSkill(index = skillActive) {
  const skill = skillItems[index];
  if (!skill || !skillRange) return;
  const ctx = skillRange;
  const insert = "$" + skill.name + " ";
  const value = box.value;
  box.value = value.slice(0, ctx.start) + insert + value.slice(ctx.end);
  const caret = ctx.start + insert.length;
  box.setSelectionRange(caret, caret);
  closeSkills();
  syncBoxDir();
  resize();
  scheduleDraftSave();
  box.focus();
}
async function syncSkills() {
  const ctx = skillContext();
  const seq = ++skillSeq;
  if (!ctx) {
    closeSkills();
    return;
  }
  const items = await listSkills(current?.cwd || "");
  if (seq !== skillSeq) return;
  const live = skillContext();
  if (!live) {
    closeSkills();
    return;
  }
  if (live.start !== ctx.start || live.end !== ctx.end || live.query !== ctx.query) {
    syncSkills();
    return;
  }
  renderSkillMenu(items, live.query, live);
}
box.oninput = () => {
  resize();
  scheduleDraftSave();
  syncSkills();
};
box.addEventListener("blur", closeSkills);
box.onkeydown = (e) => {
  if (!skillMenu.hidden && !e.isComposing) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSkills();
      return;
    }
    if (skillItems.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setSkillActive(skillActive + (e.key === "ArrowDown" ? 1 : -1));
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        chooseSkill();
        return;
      }
    }
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!running) return send();
    const mod = e.metaKey || e.ctrlKey;
    const primary = keysInverted() ? "steer" : "queue";
    const secondary = keysInverted() ? "queue" : "steer";
    send(mod ? secondary : primary);
  }
};
$("send").onclick = () => send();
$("attach").onclick = () => pickAttachments();
$("image-input").onchange = () => {
  const input = $("image-input");
  const files = Array.from(input.files || []);
  input.value = "";
  addFiles(files, "file");
};
for (const type of ["dragenter", "dragover"]) {
  $("composer").addEventListener(type, (e) => {
    if (!Array.from(e.dataTransfer?.types || []).includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
}
$("composer").addEventListener("drop", (e) => {
  const files = Array.from(e.dataTransfer?.files || []);
  if (!files.length) return;
  e.preventDefault();
  addFiles(files, "file");
});
box.addEventListener("paste", (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const files = items
    .filter(
      (item) =>
        item.kind === "file" && (item.type || "").startsWith("image/"),
    )
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  addFiles(files, "clipboard");
});
$("new").onclick = () => create(current?.cwd);
for (const id of ["choose", "open"]) $(id).onclick = () => create();
$("source").onclick = () => pickAttachments();
$("change-row").onclick = () => openChangesDialog();
$("changes-title").onclick = () => openChangesDialog();
$("changes-title").onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openChangesDialog();
  }
};
$("changes-close").onclick = () => $("changes-dialog").close();
$("diff-back").onclick = () => {
  diffSeq++;
  showChangesList();
};
$("changes-dialog").addEventListener("close", () => {
  diffSeq++;
});
$("sources-close").onclick = () => $("sources-dialog").close();
$("collapse").onclick = $("expand").onclick = () => {
  $("expand").hidden = !document.body.classList.toggle("compact");
};
$("back").onclick = () => select(historyStack[--cursor], false);
$("forward").onclick = () => select(historyStack[++cursor], false);
$("query").oninput = sidebar;
$("search").onclick = () => {
  $("query").hidden = !$("query").hidden;
  $("query").value = "";
  $("query").focus();
  sidebar();
};
$("filter").onclick = () => {
  filtered = $("filter").classList.toggle("active");
  sidebar();
};
$("recent").onclick = () => {
  recent = $("recent").classList.toggle("active");
  sidebar();
};
$("archived").onclick = () => {
  archivedView = $("archived").classList.toggle("active");
  sidebar();
};
$("all").onclick = () => openSourcesDialog();
$("section-cancel").onclick = () => {
  sectionDialogAction = null;
  $("section-dialog").close();
};
$("section-form").onsubmit = (e) => {
  const action = sectionDialogAction;
  const value = $("section-name").value.trim().slice(0, 60);
  if (!action || !value) {
    e.preventDefault();
    $("section-name").focus();
    return;
  }
  sectionDialogAction = null;
  if (action.type === "rename") {
    action.section.name = value;
    saveProjectSections();
    sidebar();
    status("Section renamed");
    return;
  }
  const section = {
    id: newProjectSectionId(),
    name: value,
    projects: [],
    collapsed: false,
  };
  projectSections.push(section);
  if (action.movePath) {
    for (const item of projectSections)
      item.projects = item.projects.filter((path) => path !== action.movePath);
    section.projects.push(action.movePath);
  }
  saveProjectSections();
  sidebar();
  status("Section created");
};
$("section-dialog").addEventListener("cancel", () => {
  sectionDialogAction = null;
});
$("section-name").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    sectionDialogAction = null;
    $("section-dialog").close();
  }
});
$("delete-cancel").onclick = () => {
  deleting = null;
  $("delete-dialog").close();
};
$("delete-form").onsubmit = () => {
  const chat = deleting;
  deleting = null;
  if (chat) deleteChat(chat);
};
function panel(show) {
  $("details").hidden = !show;
  $("toggle").classList.toggle("active", show);
}
panel(innerWidth > 1110);
$("toggle").onclick = $("right").onclick = () => panel($("details").hidden);
$("export").onclick = async () => {
  await navigator.clipboard.writeText(
    current.messages.map((m) => m.text).join("\n\n"),
  );
  status("Copied conversation");
};
$("rename").onclick = () => askRename(current);
async function computerSettings(action) {
  try {
    const state = await api.computer(action);
    $("computer-info").textContent = state.auto
      ? "All chats can control requested apps and share their UI text with the model."
      : state.name
      ? state.name + " · All chats can control this app and share its UI text with the model."
      : "Use Auto to control the app named in your request, or pick one app.";
    $("computer-options").hidden = !state.name && !state.auto;
    $("computer-auto").classList.toggle("active", state.auto);
    $("computer-off").classList.toggle("active", !state.name && !state.auto);
    $("computer-choose").classList.toggle("active", !!state.name);
    $("computer-accessibility").hidden = state.accessibility;
    $("computer-recording").hidden = !state.screen || state.recording;
    $("computer-cursor").checked = state.cursor;
    $("computer-screen").checked = state.screen;
  } catch (error) {
    $("computer-info").textContent = error.message;
  }
}
for (const id of ["auto", "choose", "off", "accessibility", "cursor", "screen", "recording"]) {
  $("computer-"+id).onclick = () => computerSettings(id);
}
function syncSettings() {
  computerSettings();
  const inverted = keysInverted();
  for (const [id, active] of [
    ["progress-on", progressEnabled],
    ["progress-off", !progressEnabled],
    ["send-queue", !inverted],
    ["send-steer", inverted],
  ]) {
    $(id).classList.toggle("active", active);
    $(id).setAttribute("aria-pressed", active);
  }
}
function setProgressEnabled(enabled) {
  if (progressEnabled === enabled) return;
  progressEnabled = enabled;
  progressGeneration++;
  localStorage.setItem("progressUpdates", enabled ? "1" : "0");
  syncSettings();
  if (running && running === current) messages(false);
}
$("progress-on").onclick = () => setProgressEnabled(true);
$("progress-off").onclick = () => setProgressEnabled(false);
function closeSettings() {
  $("settings-pop").classList.remove("open");
  $("settings").setAttribute("aria-expanded", "false");
}
function setSendMode(inverted) {
  localStorage.setItem("swapSendKeys", inverted ? "1" : "0");
  syncSettings();
  box.focus();
}
$("settings").onclick = () => {
  const pop = $("settings-pop");
  if (pop.classList.contains("open")) return closeSettings();
  syncSettings();
  pop.classList.add("open");
  $("settings").setAttribute("aria-expanded", "true");
};
$("send-queue").onclick = () => setSendMode(false);
$("send-steer").onclick = () => setSendMode(true);
$("usage").addEventListener("pointerenter", closeSettings);
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest?.("#chat-menu")) closeChatMenu();
  if (!e.target.closest?.(".settings-wrap")) closeSettings();
});
window.addEventListener("contextmenu", (e) => {
  if (
    !e.target.closest?.(".thread") &&
    !e.target.closest?.(".project-head") &&
    !e.target.closest?.(".section-head") &&
    !e.target.closest?.("#chat-menu")
  )
    closeChatMenu();
});
window.addEventListener("blur", () => {
  closeChatMenu();
  closeSettings();
});
window.addEventListener("focus", () => {
  if (current?.cwd) refreshChanges(current);
});
window.addEventListener("resize", () => {
  closeChatMenu();
  closeSettings();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeChatMenu();
    closeSettings();
  }
});
new ResizeObserver(syncTimelineHeight).observe($("messages"));
$("messages").addEventListener(
  "scroll",
  () => {
    updateScrollBottom();
    requestAnimationFrame(updateTimelineActive);
  },
  { passive: true },
);
$("scroll-bottom").addEventListener("click", () => {
  $("messages").scrollTo({ top: $("messages").scrollHeight, behavior: "smooth" });
});
let scrollBottomQueued = false;
new MutationObserver(() => {
  if (scrollBottomQueued) return;
  scrollBottomQueued = true;
  requestAnimationFrame(() => {
    scrollBottomQueued = false;
    updateScrollBottom();
  });
}).observe($("messages"), { childList: true, subtree: true, characterData: true });
window.addEventListener("resize", () => {
  hideTurnPreview();
  requestAnimationFrame(updateTimelineActive);
});
$("timeline").addEventListener("scroll", () => {
  const hovered = $("timeline").querySelector(":hover.timeline-tick");
  if (hovered) showTurnPreview(Number(hovered.dataset.index));
  else if (previewIndex >= 0) showTurnPreview(previewIndex);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") hideTurnPreview();
});
document.addEventListener("focusin", e => {
  if (!e.target.closest("#timeline,#turn-preview")) hideTurnPreview();
});
$("timeline").addEventListener("mouseleave", scheduleHidePreview);
$("turn-preview").addEventListener("mouseenter", () => {
  clearTimeout(previewHideTimer);
  previewHideTimer = null;
});
$("turn-preview").addEventListener("mouseleave", scheduleHidePreview);
window.onkeydown = (e) => {
  if (e.metaKey && ["n", "o", "k", "b"].includes(e.key)) {
    e.preventDefault();
    $({ n: "new", o: "open", k: "search", b: "collapse" }[e.key]).click();
  }
};
const USAGE_CIRCUMFERENCE = 2 * Math.PI * 7.5;
const USAGE_SAMPLE_KEY = "usage-samples";
const USAGE_METERS = ["rolling", "weekly", "monthly"];
const USAGE_WINDOWS = {
  rolling: 5 * 3600e3,
  weekly: 7 * 24 * 3600e3,
  monthly: 30 * 24 * 3600e3,
};
const USAGE_LOOKBACK = {
  rolling: 3 * 3600e3,
  weekly: 24 * 3600e3,
  monthly: 7 * 24 * 3600e3,
};
let usageBusy = false,
  usageAt = 0;
function loadUsageSamples() {
  const out = { rolling: [], weekly: [], monthly: [] };
  try {
    const raw = JSON.parse(localStorage.getItem(USAGE_SAMPLE_KEY) || "null");
    for (const key of USAGE_METERS) {
      const list = Array.isArray(raw?.[key]) ? raw[key] : [];
      out[key] = list
        .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([at, pct]) => [at, pct]);
    }
  } catch {}
  return out;
}
let usageSamples = loadUsageSamples();
function recordUsageSamples(usage) {
  const now = Date.now();
  let changed = false;
  for (const key of USAGE_METERS) {
    const pct = Number(usage?.[key]?.percent);
    if (!Number.isFinite(pct)) continue;
    let list = usageSamples[key];
    let last = list[list.length - 1];
    if (last && pct < last[1] - 0.001) {
      list = usageSamples[key] = [];
      last = null;
    }
    if (last && now - last[0] < 30000) {
      if (Math.abs(last[1] - pct) < 0.001) continue;
      list.pop();
    }
    list.push([now, pct]);
    const cutoff = now - 8 * 24 * 3600e3;
    while (list.length && list[0][0] < cutoff) list.shift();
    if (list.length > 4000) list.splice(0, list.length - 4000);
    changed = true;
  }
  if (!changed) return;
  try {
    localStorage.setItem(USAGE_SAMPLE_KEY, JSON.stringify(usageSamples));
  } catch {}
}
function formatSpan(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return hours + "h" + (rest ? " " + rest + "m" : "");
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return days + "d" + (remHours ? " " + remHours + "h" : "");
}
function formatHitTime(at) {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) return formatTime(at);
  if (at - Date.now() < 24 * 3600e3)
    return date.toLocaleString("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}
function usageForecast(key, meter, now = Date.now()) {
  if (!meter || meter.status === "rate-limited" || meter.percent >= 100) return { text: "", hint: "", rate: "" };
  const remaining = Math.max(0, 100 - meter.percent);
  const resetsAt = Date.parse(meter.resetsAt || "");
  const resetIn = Number.isFinite(resetsAt) ? resetsAt - now : null;
  let rate = 0;
  const recent = (usageSamples[key] || []).filter((p) => p[0] >= now - USAGE_LOOKBACK[key]);
  if (recent.length >= 2) {
    const span = recent[recent.length - 1][0] - recent[0][0];
    if (span >= 10 * 60000) rate = (recent[recent.length - 1][1] - recent[0][1]) / (span / 3600e3);
  }
  if (!(rate > 0) && resetIn != null && resetIn < USAGE_WINDOWS[key]) {
    const elapsed = USAGE_WINDOWS[key] - resetIn;
    if (elapsed >= 10 * 60000) rate = meter.percent / (elapsed / 3600e3);
  }
  if (!(rate > 0)) return { text: "No recent usage", hint: "", rate: "" };
  const rateShown = rate >= 10 ? Math.round(rate) : Math.round(rate * 10) / 10;
  const hint = rateShown + "%/h of this limit";
  const rateText = rateShown + "%/h";
  const hitAt = now + (remaining / rate) * 3600e3;
  if (resetIn != null && hitAt >= resetsAt) {
    const left = Math.max(0, Math.round(100 - Math.min(100, meter.percent + rate * (resetIn / 3600e3))));
    return { text: "Safe \u00b7 \u2248" + left + "% left by reset", hint, rate: rateText };
  }
  const gap = resetIn != null ? resetsAt - hitAt : null;
  return { text: "Limit in " + formatSpan(hitAt - now) + (gap != null ? " \u00b7 " + formatSpan(gap) + " before reset" : ""), hint, rate: rateText };
}
function usageLevel(percent) {
  return percent >= 90 ? "high" : percent >= 70 ? "warn" : "";
}
function usageReset(iso) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "—";
  const diff = at - Date.now();
  if (diff <= 0) return "now";
  const minutes = Math.ceil(diff / 60000);
  if (minutes < 60) return "in " + minutes + "m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (diff < 24 * 3600 * 1000)
    return "in " + hours + "h" + (rest ? " " + rest + "m" : "");
  const date = new Date(at);
  if (diff < 7 * 24 * 3600 * 1000)
    return (
      "on " +
      date.toLocaleString("en-US", {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    );
  return "on " + date.toLocaleString("en-US", { month: "short", day: "numeric" });
}
function renderAccount(account) {
  const email = typeof account?.email === "string" ? account.email.trim() : "";
  if (!email) return;
  const local = email.split("@")[0] || email;
  const avatar = $("account-avatar");
  const name = $("account-name");
  if (avatar) {
    const parts = local.split(/[._-]+/).filter(Boolean);
    const initials =
      parts.length > 1
        ? parts[0][0] + parts[1][0]
        : local.slice(0, 2);
    avatar.textContent = initials.toUpperCase() || "OC";
    avatar.title = "OpenCode account";
  }
  if (name) {
    name.textContent = local;
    name.title = "OpenCode · " + email;
  }
}
function renderUsage(result) {
  if (result?.account) renderAccount(result.account);
  const button = $("usage");
  const ring = $("usage-ring");
  const error = $("usage-error");
  if (!result?.usage) {
    ring.classList.remove("warn", "high");
    ring.style.strokeDashoffset = String(USAGE_CIRCUMFERENCE);
    $("usage-updated").textContent = "";
    error.textContent = result?.error || "Usage unavailable";
    error.hidden = false;
    for (const key of ["rolling", "weekly", "monthly"]) {
      const row = document.querySelector('.usage-row[data-meter="' + key + '"]');
      row.classList.remove("limited");
      $(`usage-${key}-pct`).textContent = "–";
      $(`usage-${key}-reset`).textContent = "Unavailable";
      const forecastEl = $(`usage-${key}-forecast`);
      forecastEl.textContent = "";
      forecastEl.title = "";
      $(`usage-${key}-rate`).textContent = "";
      const bar = $(`usage-${key}-bar`);
      bar.style.width = "0%";
      bar.classList.remove("warn", "high");
    }
    return;
  }
  recordUsageSamples(result.usage);
  const { rolling, weekly, monthly } = result.usage;
  ring.classList.remove("warn", "high");
  const ringLevel = usageLevel(weekly.percent);
  if (ringLevel) ring.classList.add(ringLevel);
  ring.style.strokeDashoffset = String(
    USAGE_CIRCUMFERENCE * (weekly.percent / 100),
  );
  $("usage-updated").textContent = result.at ? "Updated " + formatTime(result.at) : "";
  error.hidden = true;
  error.textContent = "";
  for (const [key, meter] of Object.entries({ rolling, weekly, monthly })) {
    const percent = Math.round(meter.percent);
    const remaining = Math.max(0, 100 - percent);
    const row = document.querySelector('.usage-row[data-meter="' + key + '"]');
    const limited = meter.status === "rate-limited" || meter.percent >= 100;
    row.classList.toggle("limited", limited);
    $(`usage-${key}-pct`).textContent = remaining + "% left";
    const bar = $(`usage-${key}-bar`);
    bar.style.width = remaining + "%";
    bar.classList.remove("warn", "high");
    const level = usageLevel(meter.percent);
    if (level) bar.classList.add(level);
    $(`usage-${key}-reset`).textContent =
      (limited ? "Limit reached · " : "") + "Resets " + usageReset(meter.resetsAt);
    const forecast = usageForecast(key, meter);
    const forecastEl = $(`usage-${key}-forecast`);
    forecastEl.textContent = forecast.text;
    forecastEl.title = forecast.hint;
    $(`usage-${key}-rate`).textContent = forecast.rate;
  }
}
async function refreshUsage(force = false) {
  if (usageBusy || (!force && Date.now() - usageAt < 5000)) return;
  usageBusy = true;
  try {
    const result = await api.usage();
    usageAt = Date.now();
    renderUsage(result);
  } catch (e) {
    usageAt = Date.now();
    renderUsage({ error: e.message });
  } finally {
    usageBusy = false;
  }
}
refreshUsage(true);
setInterval(() => refreshUsage(true), 60000);
setInterval(() => {
  if (!running) return;
  reconcileRunning();
  if (current?.session) refreshChatStats();
}, 4000);
window.addEventListener("focus", () => {
  if (running) reconcileRunning();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshUsage();
});
function finishBoot() {
  document.body.classList.remove("booting");
}
const bootTimer = setTimeout(finishBoot, 8000);
api
  .load()
  .then((data) => {
    chats = Array.isArray(data) ? data : [];
    let recovered = false;
    for (const chat of chats) {
      hydrateQueue(chat);
      if (!chat.id) {
        ensureChatId(chat);
        recovered = true;
      }
      recovered = recoverRunningSteps(chat) || recovered;
    }
    select(chats.find((c) => !c.archived));
    if (recovered) save();
    resumeQueuedChats();
    api
      .takeLink()
      .then((id) => {
        if (pendingDeepLink) openChatById(pendingDeepLink);
        else if (id) openChatById(id);
      })
      .catch(() => {});
  })
  .catch((e) => status(e.message))
  .finally(() => {
    clearTimeout(bootTimer);
    finishBoot();
  });
