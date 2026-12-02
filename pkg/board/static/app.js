import { initTaskTemplates } from './task-templates.js';
import { init, Terminal as GhosttyTerminal, FitAddon } from 'ghostty-web';

// Initialize ghostty-web WASM (must complete before creating terminals)
const ghosttyReady = init();

// --- Icons ---

// icon renders a 16px stroke icon from the inline sprite in index.html.
function icon(name) {
  return `<svg class="icon" width="16" height="16" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

// --- Theme ---

function getPreferredTheme() {
  const stored = localStorage.getItem("theme");
  if (stored) return stored;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("theme", theme);
  document.getElementById("btn-theme").innerHTML = icon(theme === "dark" ? "moon" : "sun");
}

applyTheme(getPreferredTheme());

document.getElementById("btn-theme").addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme") || "dark";
  applyTheme(current === "dark" ? "light" : "dark");
});

function isDark() {
  return document.documentElement.getAttribute("data-theme") !== "light";
}

// --- Sound notifications ---

const soundPreferenceKey = "sound-notifications";
let soundNotificationsEnabled = localStorage.getItem(soundPreferenceKey) === "true";
let audioContext = null;
let knownCardStatuses = null;

function updateSoundButton() {
  const button = document.getElementById("btn-sound");
  button.innerHTML = icon(soundNotificationsEnabled ? "bell" : "bell-off");
  button.title = soundNotificationsEnabled
    ? "Disable sound notifications"
    : "Play a sound when a card becomes ready";
  button.setAttribute("aria-pressed", String(soundNotificationsEnabled));
}

function getAudioContext() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return null;
  audioContext ??= new AudioContext();
  return audioContext;
}

// Play a short, quiet two-note chime without requiring an audio asset.
function playReadySound() {
  if (!soundNotificationsEnabled) return;
  const context = getAudioContext();
  if (!context) return;

  const play = () => {
    const start = context.currentTime;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.06, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
    gain.connect(context.destination);

    for (const [frequency, offset] of [[660, 0], [880, 0.09]]) {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start(start + offset);
      oscillator.stop(start + 0.32);
    }
  };

  if (context.state !== "running") return;
  play();
}

function notifyCardsThatBecameReady(nextCards) {
  if (knownCardStatuses !== null) {
    const becameReady = nextCards.some((card) =>
      card.status === "waiting" &&
      knownCardStatuses.has(card.id) &&
      knownCardStatuses.get(card.id) !== "waiting"
    );
    if (becameReady) playReadySound();
  }
  knownCardStatuses = new Map(nextCards.map((card) => [card.id, card.status]));
}

updateSoundButton();

document.getElementById("btn-sound").addEventListener("click", () => {
  soundNotificationsEnabled = !soundNotificationsEnabled;
  localStorage.setItem(soundPreferenceKey, String(soundNotificationsEnabled));
  if (soundNotificationsEnabled) getAudioContext()?.resume().catch(() => {});
  updateSoundButton();
});

// A persisted preference still needs one browser-approved user gesture before
// Web Audio can play. Do not queue old notifications while audio is blocked.
function unlockNotificationAudio() {
  if (soundNotificationsEnabled) getAudioContext()?.resume().catch(() => {});
}
document.addEventListener("pointerdown", unlockNotificationAudio, { once: true });
document.addEventListener("keydown", unlockNotificationAudio, { once: true });

// --- Session layout ---

// Agent sessions open fullscreen by default; "side" docks them to the right
// half of the screen, leaving the board usable on the left.
const sessionLayoutKey = "session-layout";
let sessionLayout = localStorage.getItem(sessionLayoutKey) === "side" ? "side" : "fullscreen";

function updateSessionLayoutButton() {
  const button = document.getElementById("btn-session-layout");
  const side = sessionLayout === "side";
  button.title = side
    ? "Open agent sessions fullscreen"
    : "Open agent sessions side by side with the board";
  button.setAttribute("aria-pressed", String(side));
}

updateSessionLayoutButton();

document.getElementById("btn-session-layout").addEventListener("click", () => {
  sessionLayout = sessionLayout === "side" ? "fullscreen" : "side";
  localStorage.setItem(sessionLayoutKey, sessionLayout);
  updateSessionLayoutButton();
});

// --- API ---

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  if (!res.ok && res.status !== 204) {
    const text = await res.text();
    const error = new Error(text || res.statusText);
    error.status = res.status;
    throw error;
  }
  if (res.status === 204) return null;
  return res.json();
}

const API = {
  listCards: () => api("/cards"),
  createCard({ prompt, projectId, attachments }) {
    const task = JSON.stringify({ prompt, projectId });
    if (!attachments.length) {
      return api("/cards", { method: "POST", body: task });
    }
    const body = new FormData();
    body.set("task", task);
    for (const file of attachments) body.append("attachments", file);
    return api("/cards", { method: "POST", headers: {}, body });
  },
  jumpCard: (id) => api(`/cards/${id}/jump`, { method: "POST" }),
  coachCard: (id) => api(`/cards/${id}/coach`, { method: "POST" }),
  deleteCard: (id) => api(`/cards/${id}`, { method: "DELETE" }),
  moveCard: (id, column) => api(`/cards/${id}/move`, { method: "POST", body: JSON.stringify({ column }) }),
  diffCard: (id, commit = "") => api(`/cards/${id}/diff${commit ? `?commit=${encodeURIComponent(commit)}` : ""}`),
  cardCommits: (id) => api(`/cards/${id}/commits`),
  prStatus: (id) => api(`/cards/${id}/pr`),
  openVSCode: (id) => api(`/cards/${id}/vscode`, { method: "POST" }),
  listProjects: () => api("/projects"),
  createProject: (data) => api("/projects", { method: "POST", body: JSON.stringify(data) }),
  updateProject: (id, data) => api(`/projects/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteProject: (id) => api(`/projects/${id}`, { method: "DELETE" }),
  reorderProjects: (ids) => api("/projects/order", { method: "PUT", body: JSON.stringify(ids) }),
  listAgents: () => api("/agents"),
  browse: (path) => api(`/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  clearColumn: (column) => api(`/columns/${encodeURIComponent(column)}/clear`, { method: "POST" }),
  listColumns: () => api("/columns"),
  updateColumns: (data) => api("/columns", { method: "PUT", body: JSON.stringify(data) }),
};

// --- State ---

let cards = [];
let projects = [];
let columns = [];
let draggedCard = null;
let homeDir = "";
let refreshSequence = 0;
let coachRefreshTimer = null;

function scheduleCoachRefresh() {
  clearTimeout(coachRefreshTimer);
  coachRefreshTimer = null;
  if (!cards.some((card) => card.coachRunning)) return;
  coachRefreshTimer = setTimeout(() => {
    coachRefreshTimer = null;
    refresh().catch(() => {});
  }, 2000);
}

async function refresh() {
  const sequence = ++refreshSequence;
  const [nextCards, nextProjects, nextColumns] = await Promise.all([
    API.listCards(),
    API.listProjects(),
    API.listColumns(),
  ]);
  if (sequence !== refreshSequence) return;
  notifyCardsThatBecameReady(nextCards);
  cards = nextCards;
  projects = nextProjects;
  columns = nextColumns;
  renderTerminalCardMeta();
  renderBoard();
  scheduleCoachRefresh();
}

// Replace the home directory prefix with "~" for display.
function shortenPath(p) {
  if (homeDir && (p === homeDir || p.startsWith(homeDir + "/"))) {
    return "~" + p.slice(homeDir.length);
  }
  return p;
}

// --- SSE ---

function connectSSE() {
  const src = new EventSource("/api/events");
  src.onmessage = () => refresh();
  src.onerror = () => {
    // Close the failed source before reconnecting, otherwise its built-in
    // retry piles up connections alongside the new one.
    src.close();
    setTimeout(connectSSE, 2000);
  };
}

// --- Two-step buttons ---

// armButton implements two-step (two-click) confirmation: the first click
// arms the button (showing its data-arm-label, or appending " ?" to a plain
// text label) and returns false; the second click returns true so the caller
// performs the action. Losing focus disarms the button, and any re-render
// replaces it, which also disarms.
function armButton(btn) {
  if (btn.dataset.armed) {
    disarmButton(btn);
    return true;
  }
  btn.dataset.armed = "true";
  btn.dataset.restore = btn.innerHTML;
  const label = btn.dataset.armLabel || `${btn.textContent} ?`;
  btn.textContent = label;
  // Expose the pending confirmation to assistive tech as well.
  if (btn.hasAttribute("aria-label")) {
    btn.dataset.restoreAriaLabel = btn.getAttribute("aria-label");
    btn.setAttribute("aria-label", `${label} Activate again to confirm.`);
  }
  btn.addEventListener("blur", () => disarmButton(btn), { once: true });
  return false;
}

function disarmButton(btn) {
  if (!btn.dataset.armed) return;
  delete btn.dataset.armed;
  btn.innerHTML = btn.dataset.restore;
  delete btn.dataset.restore;
  if (btn.dataset.restoreAriaLabel !== undefined) {
    btn.setAttribute("aria-label", btn.dataset.restoreAriaLabel);
    delete btn.dataset.restoreAriaLabel;
  }
}

// --- Render ---

// Curated accent per column. The pipeline reads left to right, so hues
// progress warm → cool, and the last column (done) is always green.
const COLUMN_PALETTE = ["#f5a524", "#c084fc", "#38bdf8", "#fb7185", "#818cf8", "#2dd4bf", "#f472b6"];

function columnColor(index, total) {
  if (index === total - 1) return "#34d399";
  return COLUMN_PALETTE[index % COLUMN_PALETTE.length];
}

function isForwardMove(srcColId, dstColId) {
  if (srcColId === dstColId) return false;
  const srcIdx = columns.findIndex((c) => c.id === srcColId);
  const dstIdx = columns.findIndex((c) => c.id === dstColId);
  return dstIdx > srcIdx;
}

// A busy agent (starting or mid-turn) cannot accept a prompt yet.
function isBusy(card) {
  return card?.status === "starting" || card?.status === "running";
}

function renderBoard() {
  const board = document.getElementById("board");
  board.innerHTML = "";

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    const color = columnColor(i, columns.length);
    const colCards = cards.filter((c) => c.column === col.id);

    const isLastCol = i === columns.length - 1;
    const headerExtra = i === 0 ? `<button class="icon-btn btn-add-task" title="New task" aria-label="New task">${icon("plus")}</button>` : "";
    const clearExtra = isLastCol && colCards.length > 0 ? `<button class="icon-btn icon-btn-danger btn-clear-column" title="Clear all cards" aria-label="Clear all cards" data-arm-label="Clear all?">${icon("trash")}</button>` : "";

    const colEl = document.createElement("div");
    colEl.className = "column";
    colEl.style.setProperty("--col-accent", color);
    colEl.innerHTML = `
      <div class="column-header">
        ${col.emoji ? `<span class="column-emoji" aria-hidden="true">${esc(col.emoji)}</span>` : `<span class="column-dot" aria-hidden="true"></span>`}
        <span class="column-title" title="${esc(col.name)}">${esc(col.name)}</span>
        <span class="card-count">${colCards.length}</span>
        <div class="column-header-actions">
          ${headerExtra}
          ${clearExtra}
        </div>
      </div>
      <div class="column-body" data-column="${esc(col.id)}"></div>
    `;

    const body = colEl.querySelector(".column-body");

    // Drop zone handlers
    body.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (isBusy(draggedCard) && isForwardMove(draggedCard.column, col.id)) {
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.dataTransfer.dropEffect = "move";
      body.classList.add("drop-target");
    });

    body.addEventListener("dragleave", (e) => {
      if (!body.contains(e.relatedTarget)) {
        body.classList.remove("drop-target");
      }
    });

    body.addEventListener("drop", async (e) => {
      e.preventDefault();
      body.classList.remove("drop-target");
      const cardId = e.dataTransfer.getData("text/plain");
      if (!cardId) return;
      if (isBusy(draggedCard) && isForwardMove(draggedCard.column, col.id)) return;
      try {
        await API.moveCard(cardId, col.id);
      } catch (err) {
        alert(err.message);
      }
    });

    if (colCards.length === 0) {
      body.innerHTML = `<div class="empty-column">${i === 0 ? "No tasks yet · press N" : "No tasks"}</div>`;
    } else {
      for (const card of colCards) {
        body.appendChild(renderCard(card, col.id));
      }
    }

    const addBtn = colEl.querySelector(".btn-add-task");
    if (addBtn) {
      addBtn.addEventListener("click", openNewTaskDialog);
    }

    const clearBtn = colEl.querySelector(".btn-clear-column");
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        if (colCards.length === 0) return;
        if (!armButton(clearBtn)) return;
        try {
          await API.clearColumn(col.id);
        } catch (err) {
          alert(err.message);
        }
      });
    }

    board.appendChild(colEl);
  }

  renderSummary();
}

// renderSummary shows live board totals in the header: how many agents are
// working and how many cards wait for a human.
function renderSummary() {
  const summary = document.getElementById("board-summary");
  if (!summary) return;
  const active = cards.filter(isBusy).length;
  const ready = cards.filter((c) => c.status === "waiting").length;
  const parts = [`<span><strong>${cards.length}</strong> ${cards.length === 1 ? "task" : "tasks"}</span>`];
  if (active) parts.push(`<span class="summary-dot" style="--summary-color: var(--warning)"></span><span><strong>${active}</strong> running</span>`);
  if (ready) parts.push(`<span class="summary-dot" style="--summary-color: var(--success)"></span><span><strong>${ready}</strong> ready</span>`);
  summary.innerHTML = parts.join("");
}

// prIcon renders an Octicon SVG (16px viewBox) for a PR status, tinted via
// currentColor by the matching .card-pr-<status> CSS class. The paths are
// GitHub's own Primer octicons: a distinct glyph per state so "ready to merge"
// and "merged" (and draft/closed) are told apart at a glance.
const PR_ICON_PATHS = {
  // git-pull-request: open, waiting for review (default before status loads).
  open: `<path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/>`,
  // git-pull-request-draft.
  draft: `<path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z"/>`,
  // git-pull-request-closed.
  closed: `<path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/>`,
  // git-merge.
  merged: `<path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z"/>`,
  // check-circle-fill: green (CI passed / approved).
  success: `<path d="M8 16A8 8 0 1 1 8 0a8 8 0 0 1 0 16Zm3.78-9.72a.751.751 0 0 0-.018-1.042.751.751 0 0 0-1.042-.018L6.75 9.19 5.28 7.72a.751.751 0 0 0-1.042.018.751.751 0 0 0-.018 1.042l2 2a.75.75 0 0 0 1.06 0Z"/>`,
  // x-circle-fill: red (CI failed / changes requested).
  failure: `<path d="M2.343 13.657A8 8 0 1 1 13.658 2.343 8 8 0 0 1 2.343 13.657ZM6.03 4.97a.751.751 0 0 0-1.042.018.751.751 0 0 0-.018 1.042L6.94 8 4.97 9.97a.749.749 0 0 0 .326 1.275.749.749 0 0 0 .734-.215L8 9.06l1.97 1.97a.749.749 0 0 0 1.275-.326.749.749 0 0 0-.215-.734L9.06 8l1.97-1.97a.749.749 0 0 0-.326-1.275.749.749 0 0 0-.734.215L8 6.94Z"/>`,
  // hourglass: yellow (CI running).
  pending: `<path d="M2.75 1h10.5a.75.75 0 0 1 0 1.5h-.75v1.25a4.75 4.75 0 0 1-1.9 3.8l-.333.25a.25.25 0 0 0 0 .4l.333.25a4.75 4.75 0 0 1 1.9 3.8v1.25h.75a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1 0-1.5h.75v-1.25a4.75 4.75 0 0 1 1.9-3.8l.333-.25a.25.25 0 0 0 0-.4L5.4 7.55a4.75 4.75 0 0 1-1.9-3.8V2.5h-.75a.75.75 0 0 1 0-1.5ZM11 2.5H5v1.25c0 1.023.482 1.986 1.3 2.6l.333.25c.934.7.934 2.1 0 2.8l-.333.25a3.251 3.251 0 0 0-1.3 2.6v1.25h6v-1.25a3.251 3.251 0 0 0-1.3-2.6l-.333-.25a1.748 1.748 0 0 1 0-2.8l.333-.25a3.251 3.251 0 0 0 1.3-2.6Z"/>`,
};

// prIconSvg wraps a status's octicon path in an <svg>. Unknown statuses fall
// back to the plain open-PR glyph.
function prIconSvg(status) {
  const path = PR_ICON_PATHS[status] || PR_ICON_PATHS.open;
  return `<svg class="card-pr-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="currentColor">${path}</svg>`;
}

// PR_STATUS_LABEL maps a PR status to a human-readable tooltip suffix.
const PR_STATUS_LABEL = {
  open: "Waiting for review",
  draft: "Draft",
  closed: "Closed",
  merged: "Merged",
  success: "Ready to merge",
  failure: "Changes needed",
  pending: "CI running",
};

// PR_APPROVED_SVG is the Octicon check mark shown, in green, when a PR has an
// approving review and no outstanding change requests. It is separate from the
// status icon so approval reads independently of CI/merge state.
const PR_APPROVED_SVG = `<svg class="card-pr-approved" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="currentColor"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"/></svg>`;

function prLinkContent(url, { status = "open", approved = false } = {}) {
  const approval = approved && status !== "merged" ? PR_APPROVED_SVG : "";
  return `${prIconSvg(status)}<span class="card-pr-label">${esc(prLabel(url))}</span>${approval}`;
}

const CARD_STATUS_LABELS = {
  starting: "Starting", running: "Running", waiting: "Ready",
  error: "Error", paused: "Paused", idle: "Idle", done: "Done", closed: "Closed",
};

function renderCard(card, colId) {
  const el = document.createElement("div");
  el.className = `card card-${card.status}`;
  el.dataset.cardId = card.id;

  el.draggable = true;

  const isLastCol = columns.length > 0 && columns[columns.length - 1].id === colId;

  const cost = formatCost(card.cost);
  const costHtml = cost ? `<span class="card-cost" title="Total agent cost">${cost}</span>` : "";

  // Show the PR's last known status while fetching its current state.
  const prLink = card.prUrl
    ? `<a class="card-pr" href="${esc(card.prUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(card.prUrl)}">${prLinkContent(card.prUrl)}</a>`
    : "";


  const coachIcon = card.coachRan || card.coachRunning
    ? `<span class="card-coach${card.coachRunning ? " card-coach-running" : ""}" title="Coach ${card.coachRunning ? "running" : "done"}" aria-label="Coach ${card.coachRunning ? "running" : "done"}">${icon("coach")}</span>`
    : "";

  el.innerHTML = `
    <div class="card-heading">
      <span class="card-status">${esc(CARD_STATUS_LABELS[card.status] || card.status)}</span>
      <span class="card-project" title="${esc(card.project)}">${esc(card.project)}</span>
      ${coachIcon}
    </div>
    <div class="card-title">${esc(card.title)}</div>
    ${costHtml || prLink ? `<div class="card-footer">${costHtml}${prLink}</div>` : ""}
    <div class="card-actions">
      <button class="icon-btn" data-action="jump" data-id="${card.id}" ${card.status === "closed" ? "disabled" : ""} title="Open agent session" aria-label="Open agent session">${icon("terminal")}</button>
      <button class="icon-btn" data-action="diff" data-id="${card.id}" title="View worktree diff" aria-label="View worktree diff">${icon("diff")}</button>
      <button class="icon-btn" data-action="vscode" data-id="${card.id}" title="Open in VSCode" aria-label="Open in VSCode">${icon("code")}</button>
      <button class="icon-btn icon-btn-danger btn-delete" data-action="delete" data-id="${card.id}" title="Delete task and worktree" aria-label="Delete task and worktree" data-arm-label="Delete?">${icon("trash")}</button>
    </div>
  `;

  el.addEventListener("click", handleCardAction);

  el.addEventListener("dragstart", (e) => {
    draggedCard = card;
    e.dataTransfer.setData("text/plain", card.id);
    e.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });

  el.addEventListener("dragend", () => {
    draggedCard = null;
    el.classList.remove("dragging");
  });

  // Restore the cached status synchronously, before the card is displayed.
  if (card.prUrl) {
    loadPRStatus(card.id, el.querySelector(".card-pr"));
  }

  return el;
}

// Keep the last known state across renders and share in-flight lookups by PR
// URL. Failed or empty responses must not erase a previously loaded status.
const prStatusCache = new Map();

function applyPRStatus(linkEl, url, info) {
  const { status, approved } = info;
  linkEl.className = `card-pr card-pr-${status}`;
  linkEl.innerHTML = prLinkContent(url, info);
  linkEl.title = `${url} — ${PR_STATUS_LABEL[status] || status}`;
  if (approved && status !== "merged") linkEl.title += " — Approved";
}

async function loadPRStatus(id, linkEl) {
  if (!linkEl) return;
  const href = linkEl.getAttribute("href");
  const request = String(Number(linkEl.dataset.prStatusRequest || 0) + 1);
  linkEl.dataset.prStatusRequest = request;
  let cached = prStatusCache.get(href);
  if (!cached) {
    cached = {};
    prStatusCache.set(href, cached);
  }
  if (cached.info) applyPRStatus(linkEl, href, cached.info);
  try {
    cached.pending ??= API.prStatus(id).then((info) => {
      if (info.status) cached.info = info;
      return info;
    }).finally(() => { cached.pending = null; });
    const info = await cached.pending;
    if (!info.status || linkEl.getAttribute("href") !== href || linkEl.dataset.prStatusRequest !== request) return;
    applyPRStatus(linkEl, href, info);
  } catch {
    // Best-effort: keep the last known status, or the default on first load.
  }
}

async function handleCardAction(e) {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;

  const { action, id } = btn.dataset;

  try {
    if (action === "jump") {
      let info;
      try {
        info = await API.jumpCard(id);
      } catch (err) {
        // 503 while the docker-agent is still coming up: tell the user instead
        // of attaching a terminal to the bare launch command.
        alert("The agent is still starting. Try again in a moment.");
        return;
      }
      const card = cards.find((c) => c.id === id);
      openTerminal(info.session, card?.title || "Terminal", id);
    } else if (action === "diff") {
      const title = cards.find((c) => c.id === id)?.title || "Diff";
      openDiffDialog(id, title);
    } else if (action === "vscode") {
      await API.openVSCode(id);
    } else if (action === "delete") {
      if (!armButton(btn)) return;
      // Optimistic removal: the card disappears on the confirming click, not
      // when the server finishes deleting. A failed delete restores it.
      btn.closest(".card")?.remove();
      cards = cards.filter((c) => c.id !== id);
      try {
        await API.deleteCard(id);
      } catch (err) {
        alert(err.message);
        await refresh();
      }
    }
  } catch (err) {
    alert(err.message);
  }
}

// --- Terminal ---

let activeTerm = null;
let activeSocket = null;
let activeCardId = null;
let terminalOpenToken = 0;

function renderTerminalCardMeta() {
  const card = cards.find((candidate) => candidate.id === activeCardId);
  const prLink = document.getElementById("terminal-pr");
  document.getElementById("terminal-project").textContent = card?.project || "";
  if (card?.prUrl) {
    const changed = prLink.getAttribute("href") !== card.prUrl;
    prLink.href = card.prUrl;
    if (changed) {
      prLink.className = "card-pr";
      prLink.title = card.prUrl;
      prLink.innerHTML = prLinkContent(card.prUrl);
      loadPRStatus(card.id, prLink);
    }
  } else {
    prLink.removeAttribute("href");
    prLink.removeAttribute("title");
    prLink.replaceChildren();
  }
}

async function openTerminal(sessionName, title, cardId) {
  const dialog = document.getElementById("terminal-dialog");
  const container = document.getElementById("terminal-container");
  document.getElementById("terminal-title").textContent = title;
  activeCardId = cardId;
  renderTerminalCardMeta();

  closeTerminal();
  const token = terminalOpenToken;
  // The dialog may already be open when switching terminals in place (e.g. the
  // agent's session to its coach): showModal() on an open dialog throws.
  // Side by side, the dialog is non-modal so the board stays interactive.
  if (!dialog.open) {
    const side = sessionLayout === "side";
    dialog.classList.toggle("dialog-side", side);
    if (side) dialog.show();
    else dialog.showModal();
  }

  await ghosttyReady;
  if (token !== terminalOpenToken || !dialog.open) return;

  const term = new GhosttyTerminal({
    cursorBlink: true,
    fontSize: 13,
    fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', Menlo, monospace",
    theme: isDark()
      ? {
          background: "#0d1117",
          foreground: "#e6edf3",
          cursor: "#58a6ff",
          selectionBackground: "#264f78",
          black: "#0d1117",
          red: "#f85149",
          green: "#3fb950",
          yellow: "#d29922",
          blue: "#58a6ff",
          magenta: "#bc8cff",
          cyan: "#39c5cf",
          white: "#b1bac4",
        }
      : {
          background: "#ffffff",
          foreground: "#1f2328",
          cursor: "#0969da",
          selectionBackground: "#b6d5f5",
          black: "#1f2328",
          red: "#cf222e",
          green: "#1a7f37",
          yellow: "#9a6700",
          blue: "#0969da",
          magenta: "#8250df",
          cyan: "#1b7c83",
          white: "#f6f8fa",
        },
  });

  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);
  activeTerm = term;

  // PR #136 fix: forward wheel events with coordinates when mouse tracking
  // is active, so tmux panes and other TUI split views scroll correctly.
  term.attachCustomWheelEventHandler((e) => {
    if (term.hasMouseTracking()) {
      term.inputHandler?.handleWheel(e);
      return true;
    }
    return false;
  });

  requestAnimationFrame(() => {
    if (token !== terminalOpenToken || !dialog.open) return;
    fitAddon.fit();

    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${location.host}/api/terminal/${sessionName}?cols=${term.cols}&rows=${term.rows}`;
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    activeSocket = socket;

    socket.onmessage = (e) => term.write(new Uint8Array(e.data));
    socket.onclose = () => term.write("\r\n\x1b[90m[session ended]\x1b[0m\r\n");
    socket.onerror = () => term.write("\r\n\x1b[31m[connection error]\x1b[0m\r\n");

    term.onData((data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    });
    term.onResize(({ cols, rows }) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "resize", cols, rows }));
    });
  });

  const resizeHandler = () => {
    clearTimeout(dialog._resizeTimer);
    // FitAddon throttles fits for 50ms; a trailing fit applies the final size.
    dialog._resizeTimer = setTimeout(() => {
      if (activeTerm === term && dialog.open) fitAddon.fit();
    }, 60);
  };
  window.addEventListener("resize", resizeHandler);
  dialog._resizeHandler = resizeHandler;
  // A wrapping header resizes the terminal without a window resize.
  dialog._resizeObserver = new ResizeObserver(resizeHandler);
  dialog._resizeObserver.observe(container);
}

function closeTerminal() {
  terminalOpenToken++;
  const dialog = document.getElementById("terminal-dialog");
  const container = document.getElementById("terminal-container");

  if (activeSocket) {
    // Closing delivers async events after the terminal has been disposed.
    activeSocket.onmessage = activeSocket.onclose = activeSocket.onerror = null;
    activeSocket.close();
    activeSocket = null;
  }
  if (activeTerm) {
    activeTerm.dispose();
    activeTerm = null;
  }

  container.innerHTML = "";
  clearTimeout(dialog._resizeTimer);
  dialog._resizeTimer = null;
  dialog._resizeObserver?.disconnect();
  dialog._resizeObserver = null;

  if (dialog._resizeHandler) {
    window.removeEventListener("resize", dialog._resizeHandler);
    dialog._resizeHandler = null;
  }
}

document.getElementById("close-terminal").addEventListener("click", () => {
  document.getElementById("terminal-dialog").close();
});

// Diff/Code buttons in the terminal header act on the current card.
document.getElementById("terminal-diff").addEventListener("click", () => {
  if (!activeCardId) return;
  const title = cards.find((c) => c.id === activeCardId)?.title || "Diff";
  openDiffDialog(activeCardId, title);
});

document.getElementById("terminal-vscode").addEventListener("click", async () => {
  if (!activeCardId) return;
  try {
    await API.openVSCode(activeCardId);
  } catch (err) {
    alert(err.message);
  }
});

// The harness coach reviews the card's session and suggests how to improve the
// agent config, its tools and the column prompts. The board runs it as a
// second agent session, which we attach the terminal to; a coach already
// running for the card is reattached, so its answers are not lost.
const coachBtn = document.getElementById("terminal-coach");

coachBtn.addEventListener("click", async () => {
  if (!activeCardId) return;
  const cardId = activeCardId;
  const card = cards.find((c) => c.id === cardId);
  coachBtn.disabled = true;
  try {
    const info = await API.coachCard(cardId);
    const coachedCard = cards.find((c) => c.id === cardId);
    if (coachedCard) {
      coachedCard.coachRan = true;
      coachedCard.coachRunning = true;
    }
    renderBoard();
    scheduleCoachRefresh();
    await openTerminal(info.session, `🎓 ${card?.title || "Coach"}`, cardId);
  } catch (err) {
    alert(err.message);
  } finally {
    coachBtn.disabled = false;
  }
});

// Copy the card's full text to the clipboard: the full title once the agent
// has generated one, otherwise the full prompt (the placeholder title is a
// truncated version of it). GitHub-style icons: copy at rest, a green check
// as brief confirmation.
const COPY_ICON_SVG = icon("copy");
const CHECK_ICON_SVG = icon("check");

const copyTitleBtn = document.getElementById("terminal-copy-title");
copyTitleBtn.innerHTML = COPY_ICON_SVG;

copyTitleBtn.addEventListener("click", async () => {
  const card = cards.find((c) => c.id === activeCardId);
  // Prefer the full prompt while the title is still the truncated
  // placeholder; fall back to the displayed title for cards predating the
  // prompt column.
  const text =
    (card && (card.titleGenerated ? card.title : card.prompt || card.title)) ||
    document.getElementById("terminal-title").textContent;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return; // clipboard unavailable (e.g. insecure context)
  }
  copyTitleBtn.innerHTML = CHECK_ICON_SVG;
  copyTitleBtn.classList.add("copied");
  setTimeout(() => {
    copyTitleBtn.innerHTML = COPY_ICON_SVG;
    copyTitleBtn.classList.remove("copied");
  }, 1500);
});

// Send a byte sequence to the agent if the terminal socket is live.
function sendToAgent(data) {
  if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
    activeSocket.send(data);
  }
}

// CSI-u modifier field: 1 + bitmask (shift=1, alt=2, ctrl=4, super=8).
function csiuModifiers(e) {
  return 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0) + (e.metaKey ? 8 : 0);
}

// The terminal dialog hosts a live TUI. Two classes of keys need help reaching
// the agent, both intercepted here (capture phase, before ghostty-web's own
// keydown handler) and stopped so the <dialog> never dismisses and ghostty
// never double-encodes:
//
//   - ESC: use tmux's application Escape sequence. A bare `\x1b` can merge
//     with the next key in the PTY and be interpreted as an Alt combination.
//     tmux decodes `\x1bO[` to a single Escape for the agent.
//   - Ctrl+<digit/symbol> (e.g. C-1, C-2): these have no legacy byte, so
//     ghostty (not in Kitty mode here) drops the Ctrl and sends a bare `1`.
//     We emit the CSI-u sequence (`\x1b[<code>;<mods>u`) ourselves; tmux's
//     extended-keys then bridges it to the agent. Ctrl+<letter> is left
//     alone: it already maps to a C0 control byte that ghostty sends.
document.getElementById("terminal-dialog").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    sendToAgent("\x1bO[");
    return;
  }
  if (e.ctrlKey && e.key.length === 1 && !/[a-z]/i.test(e.key)) {
    e.preventDefault();
    e.stopPropagation();
    sendToAgent(`\x1b[${e.key.codePointAt(0)};${csiuModifiers(e)}u`);
  }
}, true);

// Belt and suspenders: if the browser still tries to dismiss the dialog on
// ESC (e.g. before our keydown listener runs), keep it open.
document.getElementById("terminal-dialog").addEventListener("cancel", (e) => {
  e.preventDefault();
});

document.getElementById("terminal-dialog").addEventListener("close", closeTerminal);

// Generic close button for all dialogs
document.querySelectorAll(".dialog-close[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => {
    btn.closest("dialog").close();
  });
});

// Chromium/WebKit sometimes leave a stale composited layer of a closed dialog
// (backdrop-filter invalidation bugs), ghosting it over the board until a full
// navigation. Toggling a transform on the board forces the compositor to
// rebuild its layers after any dialog closes.
function nudgeRepaint() {
  const board = document.getElementById("board");
  board.style.transform = "translateZ(0)";
  requestAnimationFrame(() => {
    board.style.transform = "";
  });
}

document.querySelectorAll("dialog").forEach((d) => {
  d.addEventListener("close", nudgeRepaint);
});

// --- Dialogs ---

// New task dialog
const taskTemplates = initTaskTemplates({ api, esc });
const taskProject = document.getElementById("task-project");
const taskProjectPreference = "new-task-project";
const taskFileInput = document.getElementById("task-file-input");
const taskFileList = document.getElementById("task-files");
const taskUploadStatus = document.getElementById("task-upload-status");
const taskAttach = document.getElementById("task-attach");
let taskFiles = [];

taskAttach.addEventListener("click", () => taskFileInput.click());
taskFileInput.addEventListener("change", () => {
  const files = taskFiles.concat([...taskFileInput.files]);
  taskFileInput.value = "";
  if (taskAttach.disabled) return;
  if (files.length > 10 || files.reduce((total, file) => total + file.size, 0) > 20 * 1024 * 1024) {
    taskUploadStatus.textContent = "You can attach up to 10 files, totaling 20 MiB.";
    return;
  }
  taskFiles = files;
  taskUploadStatus.textContent = "";
  renderTaskFiles();
});
taskFileList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-remove-file]");
  if (!button || taskAttach.disabled) return;
  const index = Number(button.dataset.removeFile);
  taskFiles.splice(index, 1);
  taskUploadStatus.textContent = "";
  renderTaskFiles();
  (taskFileList.querySelectorAll("button")[index] ?? taskAttach).focus();
});

function renderTaskFiles() {
  taskFileList.innerHTML = taskFiles.map((file, index) => `
    <li><span title="${esc(file.name)}">${esc(file.name)}</span>
    <button type="button" class="icon-btn" aria-label="Remove ${esc(file.name)}" data-remove-file="${index}">${icon("close")}</button></li>
  `).join("");
}
taskProject.addEventListener("change", () => localStorage.setItem(taskProjectPreference, taskProject.value));

// Each opening of the dialog is a generation: a creation started in an
// earlier opening must not close, reset or re-enable the current one.
let taskDialogGeneration = 0;
let taskSubmittingGeneration = -1;

async function openNewTaskDialog() {
  taskDialogGeneration++;
  const previousProject = localStorage.getItem(taskProjectPreference);
  taskProject.innerHTML = projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  taskProject.value = projects.find((p) => p.id === previousProject)?.id ?? projects[0]?.id ?? "";
  taskUploadStatus.textContent = "";
  resetNewTaskSubmit();
  document.getElementById("new-task-dialog").showModal();
  taskTemplates.focus();
  await taskTemplates.loadPicker();
}

function setTaskUploadPending(pending) {
  taskAttach.disabled = pending;
  taskFileList.querySelectorAll("button").forEach((button) => { button.disabled = pending; });
}

function resetNewTaskSubmit() {
  setTaskUploadPending(false);
  const submitBtn = document.getElementById("new-task-dialog").querySelector("button[type=submit]");
  submitBtn.disabled = false;
  submitBtn.classList.remove("btn-loading");
  submitBtn.querySelector(".btn-label").textContent = "Create task";
}

document.getElementById("new-task-dialog").querySelector("form").addEventListener("submit", submitNewTask);

document.getElementById("new-task-dialog").addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    document.getElementById("new-task-dialog").querySelector("form").requestSubmit();
  }
});

async function submitNewTask(e) {
  e.preventDefault();
  const generation = taskDialogGeneration;
  if (taskSubmittingGeneration === generation) return;
  const prompt = taskTemplates.getPrompt();
  const projectId = taskProject.value;

  if (!prompt) return;

  const dialog = document.getElementById("new-task-dialog");
  const submitBtn = dialog.querySelector("button[type=submit]");
  const label = submitBtn.querySelector(".btn-label");
  taskSubmittingGeneration = generation;
  setTaskUploadPending(true);
  submitBtn.disabled = true;
  submitBtn.classList.add("btn-loading");
  label.textContent = "Creating…";

  try {
    await API.createCard({ prompt, projectId, attachments: taskFiles });
    if (generation !== taskDialogGeneration) return;
    dialog.close();
    taskTemplates.resetPicker();
    taskFiles = [];
    renderTaskFiles();
  } catch (err) {
    alert(err.message);
    if (generation !== taskDialogGeneration) return;
    resetNewTaskSubmit();
  } finally {
    if (taskSubmittingGeneration === generation) taskSubmittingGeneration = -1;
  }
}

document.getElementById("new-task-dialog").addEventListener("close", () => {
  // close events are queued: one for a previous opening may arrive after
  // the dialog has already been reopened, and must not touch it.
  if (document.getElementById("new-task-dialog").open) return;
  resetNewTaskSubmit();
});

// Projects dialog
let selectedProjectId = null;
let editingProjectId = null;
let newProjectDraft = null;
let projectSavePending = false;

document.getElementById("btn-projects").addEventListener("click", async () => {
  if (projectSavePending) return;
  stopEditingProject();
  selectedProjectId = projects.find((p) => p.id === selectedProjectId)?.id || projects[0]?.id || null;
  renderProjects();
  await populateAgentSelect();
  document.getElementById("projects-dialog").showModal();
});

document.getElementById("proj-new").addEventListener("click", () => {
  if (projectSavePending) return;
  stopEditingProject();
  selectedProjectId = null;
  renderProjects();
  document.getElementById("proj-name").focus();
});

document.getElementById("projects-list").addEventListener("click", (e) => {
  const button = e.target.closest(".project-select");
  if (!button || projectSavePending) return;
  stopEditingProject();
  selectedProjectId = button.dataset.id;
  renderProjectSelection();
});

// Populate the agent <select> with the YAML configs found under ~/.agents.
async function populateAgentSelect() {
  const select = document.getElementById("proj-agent");
  let agents = [];
  try {
    agents = await API.listAgents();
  } catch {
    // Leave the list empty on error; the default agent is used server-side.
  }
  const options = [];
  for (const a of agents) {
    options.push(`<option value="${esc(a)}">${esc(a.split("/").pop())}</option>`);
  }
  const value = select.value;
  select.innerHTML = options.join("");
  setProjectAgent(value);
}

function setProjectAgent(agent) {
  const select = document.getElementById("proj-agent");
  if (agent && ![...select.options].some((option) => option.value === agent)) {
    select.insertAdjacentHTML("beforeend", `<option value="${esc(agent)}">${esc(agent.split("/").pop())}</option>`);
  }
  if (agent) select.value = agent;
}

function projectFormValues() {
  return {
    name: document.getElementById("proj-name").value,
    repoPath: document.getElementById("proj-repo").value,
    agent: document.getElementById("proj-agent").value,
    instructions: document.getElementById("proj-instructions").value,
  };
}

function fillProjectForm(project) {
  document.getElementById("proj-name").value = project.name;
  document.getElementById("proj-repo").value = project.repoPath;
  setProjectAgent(project.agent);
  document.getElementById("proj-agent").value = project.agent;
  document.getElementById("proj-instructions").value = project.instructions ?? "";
}

function stopEditingProject() {
  if (!editingProjectId) return;
  editingProjectId = null;
  fillProjectForm(newProjectDraft);
  newProjectDraft = null;
}

document.getElementById("proj-cancel").addEventListener("click", () => {
  if (projectSavePending) return;
  stopEditingProject();
  renderProjectSelection();
  document.getElementById("proj-edit")?.focus();
});

function setProjectSavePending(pending) {
  projectSavePending = pending;
  document.querySelectorAll("#projects-dialog input, #projects-dialog textarea, #projects-dialog select, #projects-dialog button:not([data-close])").forEach((control) => {
    control.disabled = pending;
  });
}

document.getElementById("projects-dialog").querySelector("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (projectSavePending) return;
  const name = document.getElementById("proj-name").value.trim();
  const repoPath = document.getElementById("proj-repo").value.trim();
  const agent = document.getElementById("proj-agent").value.trim();
  const instructions = document.getElementById("proj-instructions").value;

  if (!name) return;

  setProjectSavePending(true);
  try {
    const data = { name, repoPath, agent, instructions };
    const project = editingProjectId
      ? await API.updateProject(editingProjectId, data)
      : await API.createProject(data);
    if (editingProjectId) {
      stopEditingProject();
    } else {
      fillProjectForm({ name: "", repoPath: "", agent: "", instructions: "" });
    }
    selectedProjectId = project.id;
    const index = projects.findIndex((p) => p.id === project.id);
    if (index === -1) projects.push(project);
    else projects[index] = project;
    renderProjects();
    await refresh();
    renderProjects();
  } catch (err) {
    alert(err.message);
  } finally {
    setProjectSavePending(false);
  }
});

function renderProjects() {
  const list = document.getElementById("projects-list");
  if (editingProjectId && !projects.some((p) => p.id === editingProjectId)) {
    stopEditingProject();
  }
  if (selectedProjectId && !projects.some((p) => p.id === selectedProjectId)) {
    selectedProjectId = projects[0]?.id || null;
  }
  document.getElementById("projects-count").textContent = `${projects.length} project${projects.length === 1 ? "" : "s"}`;
  if (projects.length === 0) {
    list.innerHTML = `<div class="empty-column">No projects yet</div>`;
  } else {
    list.innerHTML = projects.map((p) => `
      <div class="project-item" draggable="true" data-id="${esc(p.id)}">
        <span class="project-drag" title="Drag to reorder" aria-hidden="true">☰</span>
        <button type="button" class="project-select" data-id="${esc(p.id)}" aria-pressed="false">
          <span class="project-name" title="${esc(p.name)}">${esc(p.name)}</span>
          <span class="project-repo" title="${esc(p.repoPath)}">${esc(shortenPath(p.repoPath))}</span>
        </button>
      </div>
    `).join("");
    enableProjectDragReorder(list);
  }
  renderProjectSelection();
}

function renderProjectSelection() {
  const project = projects.find((p) => p.id === selectedProjectId);
  document.querySelectorAll("#projects-list .project-select").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.id === selectedProjectId));
  });
  const inspector = document.getElementById("project-inspector");
  const editing = !!project && editingProjectId === project.id;
  inspector.hidden = !project || editing;
  document.querySelector("#projects-dialog .project-form").hidden = !!project && !editing;
  document.getElementById("proj-form-title").textContent = editing ? "Edit project" : "Add project";
  document.getElementById("proj-submit").textContent = editing ? "Save changes" : "Add project";
  document.getElementById("proj-cancel").hidden = !editing;
  document.getElementById("proj-edit-note").hidden = !editing;
  if (!project) {
    inspector.innerHTML = "";
    return;
  }
  inspector.innerHTML = `
    <h3>Project details</h3>
    <h4 class="project-detail-name">${esc(project.name)}</h4>
    <dl class="project-details">
      <dt>Repository</dt><dd>${esc(project.repoPath)}</dd>
      <dt>Agent</dt><dd>${esc(project.agent)}</dd>
      <dt>Additional instructions</dt><dd class="project-instructions">${esc(project.instructions || "No additional instructions.")}</dd>
    </dl>
    <div class="dialog-actions">
      <button type="button" id="proj-edit" class="btn btn-primary">Edit project</button>
      <button type="button" id="proj-delete" class="btn btn-danger">${icon("trash")} Delete project</button>
    </div>
  `;
  document.getElementById("proj-edit").addEventListener("click", () => {
    if (projectSavePending) return;
    newProjectDraft = projectFormValues();
    editingProjectId = project.id;
    fillProjectForm(project);
    renderProjectSelection();
    document.getElementById("proj-name").focus();
  });
  document.getElementById("proj-delete").addEventListener("click", () => window.deleteProject(project.id));
}

// Drag-and-drop reordering of project items. On drop, the new order is
// persisted and the board refreshed.
function enableProjectDragReorder(list) {
  let dragged = null;

  list.querySelectorAll(".project-item").forEach((item) => {
    item.addEventListener("dragstart", (e) => {
      if (projectSavePending) {
        e.preventDefault();
        return;
      }
      dragged = item;
      item.classList.add("dragging");
    });

    item.addEventListener("dragend", async () => {
      if (!dragged) return;
      item.classList.remove("dragging");
      dragged = null;
      const ids = [...list.querySelectorAll(".project-item")].map((el) => el.dataset.id);
      try {
        await API.reorderProjects(ids);
        await refresh();
      } catch (err) {
        alert(err.message);
      }
    });

    item.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (!dragged || dragged === item) return;
      const rect = item.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      list.insertBefore(dragged, after ? item.nextSibling : item);
    });
  });
}

window.deleteProject = async (id) => {
  if (projectSavePending) return;
  setProjectSavePending(true);
  try {
    await API.deleteProject(id);
    projects = projects.filter((p) => p.id !== id);
    renderProjects();
    await refresh();
    renderProjects();
  } catch (err) {
    alert(err.message);
  } finally {
    setProjectSavePending(false);
  }
};

// --- Folder picker ---

// Server-side folder browser bound to the repo-path input.
let folderCurrentPath = "";

async function loadFolder(path) {
  let data;
  try {
    data = await API.browse(path);
  } catch (err) {
    alert(err.message);
    return;
  }
  folderCurrentPath = data.path;
  document.getElementById("folder-current").textContent = data.path;

  const rows = [];
  if (data.parent) {
    rows.push(`<button type="button" class="folder-entry folder-up" data-path="${esc(data.parent)}">⤴ ..</button>`);
  }
  for (const dir of data.dirs) {
    const full = `${data.path.replace(/\/$/, "")}/${dir}`;
    rows.push(`<button type="button" class="folder-entry" data-path="${esc(full)}">📁 ${esc(dir)}</button>`);
  }
  document.getElementById("folder-list").innerHTML = rows.join("") || `<div class="empty-column">No subfolders</div>`;
}

document.getElementById("proj-repo-browse").addEventListener("click", () => {
  const current = document.getElementById("proj-repo").value.trim();
  loadFolder(current);
  document.getElementById("folder-dialog").showModal();
});

document.getElementById("folder-list").addEventListener("click", (e) => {
  const btn = e.target.closest(".folder-entry");
  if (btn) loadFolder(btn.dataset.path);
});

document.getElementById("folder-select").addEventListener("click", () => {
  document.getElementById("proj-repo").value = folderCurrentPath;
  document.getElementById("folder-dialog").close();
});

// Columns dialog: a full editor for the board's columns. Rows can be
// reordered by their drag handle, renamed, given a new emoji and prompt,
// deleted, or added; nothing is persisted until Save posts the whole list.
document.getElementById("btn-columns").addEventListener("click", () => {
  renderColumnsEditor();
  document.getElementById("columns-dialog").showModal();
});

document.getElementById("col-add").addEventListener("click", () => {
  const list = document.getElementById("columns-list");
  list.insertAdjacentHTML("beforeend", columnEditorItem({ id: "", name: "", emoji: "", prompt: "" }));
  const item = list.lastElementChild;
  wireColumnEditorItem(item);
  item.querySelector(".col-name").focus();
});

document.getElementById("columns-dialog").querySelector("form").addEventListener("submit", async (e) => {
  e.preventDefault();

  const updates = [...document.querySelectorAll("#columns-list .column-edit-item")].map((el) => ({
    id: el.dataset.id,
    name: el.querySelector(".col-name").value.trim(),
    emoji: el.querySelector(".col-emoji").value.trim(),
    prompt: el.querySelector(".col-prompt").value,
  }));

  try {
    columns = await API.updateColumns(updates);
    renderBoard();
    document.getElementById("columns-dialog").close();
  } catch (err) {
    alert(err.message);
  }
});

function columnEditorItem(col) {
  return `
    <div class="column-edit-item" data-id="${esc(col.id)}">
      <div class="column-edit-row">
        <span class="column-drag" title="Drag to reorder">☰</span>
        <input class="col-emoji" type="text" value="${esc(col.emoji)}" placeholder="🔨" title="Emoji" autocomplete="off">
        <input class="col-name" type="text" value="${esc(col.name)}" placeholder="Column name" required autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
        <button type="button" class="icon-btn icon-btn-danger col-delete" title="Delete column" aria-label="Delete column">${icon("trash")}</button>
      </div>
      <textarea class="col-prompt" rows="3" placeholder="No prompt (manual column)" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">${esc(col.prompt)}</textarea>
    </div>
  `;
}

function renderColumnsEditor() {
  const list = document.getElementById("columns-list");
  list.innerHTML = columns.map((col) => columnEditorItem(col)).join("");
  list.querySelectorAll(".column-edit-item").forEach(wireColumnEditorItem);
}

// Drag-to-reorder and delete for one column editor row. The row is only
// draggable while the handle is held, so text selection in the inputs keeps
// working.
let draggedColumnItem = null;

function wireColumnEditorItem(item) {
  const list = item.parentElement;

  item.querySelector(".column-drag").addEventListener("mousedown", () => {
    item.draggable = true;
    // A press without a drag must not leave the row draggable, or text
    // selection in its inputs would start a row drag. During a real drag the
    // mouseup fires at drop time, after dragstart, so the drag is unaffected.
    document.addEventListener("mouseup", () => {
      item.draggable = false;
    }, { once: true });
  });

  item.addEventListener("dragstart", () => {
    draggedColumnItem = item;
    item.classList.add("dragging");
  });

  item.addEventListener("dragend", () => {
    item.draggable = false;
    item.classList.remove("dragging");
    draggedColumnItem = null;
  });

  item.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!draggedColumnItem || draggedColumnItem === item) return;
    const rect = item.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    list.insertBefore(draggedColumnItem, after ? item.nextSibling : item);
  });

  // Deletion is local until Save; the server rejects deleting a column that
  // still has cards.
  item.querySelector(".col-delete").addEventListener("click", () => {
    item.remove();
  });
}

// --- Diff Dialog ---

// Files larger than this stay collapsed by default to avoid huge initial layouts.
const DIFF_AUTO_COLLAPSE_LINES = 500;
// Hard cap on rendered rows per file. Browsers struggle with millions of <tr>s
// (e.g. checked-in lockfiles); a truncation notice is appended when this hits.
const DIFF_MAX_LINES_PER_FILE = 5000;
// Number of files rendered per animation frame, so the UI stays responsive on
// huge diffs.
const DIFF_FILES_PER_FRAME = 5;

let diffRenderToken = 0;
let diffSessionToken = 0;
let diffCardId = null;
let diffExplorerVisible = localStorage.getItem("diff-explorer") !== "false";

function updateDiffExplorer() {
  document.getElementById("diff-explorer").hidden = !diffExplorerVisible;
  const button = document.getElementById("diff-toggle-explorer");
  button.setAttribute("aria-expanded", String(diffExplorerVisible));
  button.title = diffExplorerVisible ? "Hide file explorer" : "Show file explorer";
}

updateDiffExplorer();

document.getElementById("diff-toggle-explorer").addEventListener("click", () => {
  diffExplorerVisible = !diffExplorerVisible;
  updateDiffExplorer();
  try {
    localStorage.setItem("diff-explorer", String(diffExplorerVisible));
  } catch {
    // Keep the toggle usable when browser storage is unavailable.
  }
});

document.getElementById("diff-file-tree").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-diff-index]");
  if (!button) return;
  for (const item of document.querySelectorAll("#diff-file-tree button[aria-current]")) {
    item.removeAttribute("aria-current");
  }
  button.setAttribute("aria-current", "true");
  revealDiffFile(Number(button.dataset.diffIndex));
});

function revealDiffFile(index) {
  const file = document.getElementById(`diff-file-${index}`);
  if (!file) return false;
  file.open = true;
  file.scrollIntoView({ block: "start" });
  file.querySelector("summary").focus({ preventScroll: true });
  return true;
}

function updateDiffCommitNavigation() {
  const selector = document.getElementById("diff-commit-select");
  const index = selector.selectedIndex;
  const firstCommitIndex = selector.options[0]?.value === "" ? 1 : 0;
  document.getElementById("diff-commit-prev").disabled = index <= firstCommitIndex;
  document.getElementById("diff-commit-next").disabled = index < 0 || index >= selector.options.length - 1;
}

document.getElementById("diff-commit-select").addEventListener("change", () => {
  updateDiffCommitNavigation();
  loadDiffSelection();
});

for (const [id, step] of [["diff-commit-prev", -1], ["diff-commit-next", 1]]) {
  document.getElementById(id).addEventListener("click", () => {
    const selector = document.getElementById("diff-commit-select");
    selector.selectedIndex += step;
    updateDiffCommitNavigation();
    loadDiffSelection();
  });
}

async function loadDiffCommits(cardId, token) {
  const status = document.getElementById("diff-commit-status");
  try {
    const { commits, hasUncommittedChanges } = await API.cardCommits(cardId);
    if (token !== diffSessionToken) return;
    const selector = document.getElementById("diff-commit-select");
    if (hasUncommittedChanges) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "All changes (including uncommitted)";
      selector.append(option);
    }
    for (const [index, commit] of commits.entries()) {
      const option = document.createElement("option");
      option.value = commit.hash;
      option.textContent = `${index + 1}. ${commit.hash.slice(0, 7)} ${commit.subject}`;
      selector.append(option);
    }
    selector.disabled = selector.options.length <= 1;
    status.textContent = commits.length ? `${commits.length} commit${commits.length === 1 ? "" : "s"} · oldest first` : "No commits yet";
    updateDiffCommitNavigation();
  } catch {
    if (token === diffSessionToken) status.textContent = "Could not load commits";
  }
}

async function openDiffDialog(cardId, title) {
  const dialog = document.getElementById("diff-dialog");
  diffCardId = cardId;
  ++diffRenderToken;
  const session = ++diffSessionToken;
  const selector = document.getElementById("diff-commit-select");
  selector.innerHTML = "";
  selector.disabled = true;
  document.getElementById("diff-commit-status").textContent = "Loading commits…";
  updateDiffCommitNavigation();
  document.getElementById("diff-title").textContent = title;
  document.getElementById("diff-project").textContent =
    cards.find((c) => c.id === cardId)?.project || "";
  resetDiffView();
  dialog.showModal();
  await loadDiffCommits(cardId, session);
  if (session === diffSessionToken) await loadDiffSelection();
}

function resetDiffView() {
  const container = document.getElementById("diff-container");
  container.innerHTML = `<div class="diff-loading">Loading diff…</div>`;
  container.scrollTop = 0;
  document.getElementById("diff-file-tree").innerHTML = "";
  return container;
}

async function loadDiffSelection() {
  const cardId = diffCardId;
  if (!cardId) return;
  const commit = document.getElementById("diff-commit-select").value;
  const container = resetDiffView();
  const token = ++diffRenderToken;

  try {
    const data = await API.diffCard(cardId, commit);
    if (token !== diffRenderToken) return;
    const diff = data.diff || "";
    if (!diff.trim()) {
      container.innerHTML = `<div class="diff-empty">${commit ? "This commit has no file changes" : "No changes"}</div>`;
      return;
    }
    renderDiffInto(container, diff, token);
  } catch (err) {
    if (token !== diffRenderToken) return;
    container.innerHTML = `<div class="diff-empty">Error: ${esc(err.message)}</div>`;
  }
}

function renderDiffInto(container, rawDiff, token) {
  const files = parseDiffFiles(rawDiff);
  const tree = document.getElementById("diff-file-tree");
  tree.innerHTML = "";
  const directories = new Map([["", tree]]);
  if (files.length === 0) {
    container.innerHTML = `<div class="diff-empty">No changes</div>`;
    return;
  }

  container.innerHTML = renderDiffStats(files);

  // Render files incrementally in batches so the main thread stays free.
  let i = 0;
  const renderBatch = () => {
    if (token !== diffRenderToken) return;
    const end = Math.min(i + DIFF_FILES_PER_FRAME, files.length);
    let html = "";
    for (; i < end; i++) {
      appendDiffTreeFile(directories, files[i], i);
      html += renderDiffFile(files[i], i);
    }
    container.insertAdjacentHTML("beforeend", html);
    if (i < files.length) {
      requestAnimationFrame(renderBatch);
    }
  };
  requestAnimationFrame(renderBatch);
}

function renderDiffFile(file, index = 0) {
  const { added, removed, lineCount } = file;

  let rendered = 0;
  let truncated = false;
  let linesHtml = file.metadata
    ? `<tr class="diff-hunk-header"><td colspan="3">${esc(file.metadata)}</td></tr>`
    : "";
  for (const hunk of file.hunks) {
    if (rendered >= DIFF_MAX_LINES_PER_FILE) {
      truncated = true;
      break;
    }
    linesHtml += `<tr class="diff-hunk-header"><td colspan="3">${esc(hunk.header)}</td></tr>`;
    for (const line of hunk.lines) {
      if (rendered >= DIFF_MAX_LINES_PER_FILE) {
        truncated = true;
        break;
      }
      const cls = line.type === "+" ? "diff-add" : line.type === "-" ? "diff-del" : "diff-ctx";
      const oldNum = line.oldNum ?? "";
      const newNum = line.newNum ?? "";
      linesHtml += `<tr class="${cls}"><td class="diff-ln">${oldNum}</td><td class="diff-ln">${newNum}</td><td class="diff-code">${esc(line.text)}</td></tr>`;
      rendered++;
    }
  }
  if (truncated) {
    const remaining = lineCount - rendered;
    linesHtml += `<tr class="diff-hunk-header"><td colspan="3">… ${remaining} more line${remaining !== 1 ? "s" : ""} not shown</td></tr>`;
  }

  const badge = `<span class="diff-file-adds">+${added}</span> <span class="diff-file-dels">-${removed}</span>`;
  const openAttr = lineCount > DIFF_AUTO_COLLAPSE_LINES ? "" : " open";

  return `
    <details id="diff-file-${index}" class="diff-file"${openAttr}>
      <summary class="diff-file-header">
        <span class="diff-file-name">${esc(file.name)}</span>
        <span class="diff-file-stats">${badge}</span>
      </summary>
      <table class="diff-table">${linesHtml}</table>
    </details>
  `;
}

function renderDiffStats(files) {
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const file of files) {
    totalAdded += file.added;
    totalRemoved += file.removed;
  }
  return `
    <div class="diff-stats">
      <span>${files.length} file${files.length !== 1 ? "s" : ""} changed</span>
      <span class="diff-file-adds">+${totalAdded}</span>
      <span class="diff-file-dels">-${totalRemoved}</span>
    </div>
  `;
}

function appendDiffTreeFile(directories, file, index) {
  const parts = file.name.split("/");
  const name = parts.pop();
  let path = "";
  let parent = directories.get(path);
  for (const part of parts) {
    path += part + "/";
    if (!directories.has(path)) {
      const folder = document.createElement("details");
      folder.open = true;
      const label = document.createElement("summary");
      label.textContent = part;
      const children = document.createElement("div");
      children.className = "diff-tree-children";
      folder.append(label, children);
      parent.append(folder);
      directories.set(path, children);
    }
    parent = directories.get(path);
  }
  const change = file.change || "modified";
  const label = { added: "Added", deleted: "Deleted", modified: "Modified" }[change];
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.diffIndex = String(index);
  button.dataset.change = change;
  button.title = `${file.name} — ${label}`;
  button.setAttribute("aria-label", button.title);
  const filename = document.createElement("span");
  filename.className = "diff-tree-name";
  filename.textContent = name;
  const badge = document.createElement("span");
  badge.className = "diff-tree-status";
  badge.setAttribute("aria-hidden", "true");
  badge.textContent = label[0];
  button.append(filename, badge);
  parent.append(button);
}

// Git quotes special characters and encodes non-ASCII bytes as octal escapes.
function decodeDiffPath(path) {
  if (!path.startsWith('"')) return path;
  const escapes = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" };
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\(.)/g, (match, escaped) => {
    if (escaped !== undefined) return escapes[escaped] ?? escaped;
    const bytes = match.match(/[0-7]{3}/g).map((octal) => parseInt(octal, 8));
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(bytes));
  });
}

function parseDiffFiles(raw) {
  const files = [];
  const fileChunks = raw.split(/^diff --git /m).filter(Boolean);

  for (const chunk of fileChunks) {
    const lines = chunk.split("\n");
    // Extract file name from "a/... b/..."
    const firstLine = lines[0] || "";
    const match = firstLine.match(/ ("b\/(?:\\.|[^"\\])*"|b\/.+)$/);
    const samePath = firstLine.match(/^a\/(.+) b\/\1$/);
    let name = samePath ? samePath[1] : match ? decodeDiffPath(match[1]).slice(2) : firstLine;
    // Extended headers disambiguate names containing spaces or " b/".
    const renamed = lines.find((line) => /^(rename|copy) to /.test(line));
    const newPath = lines.find((line) => line.startsWith("+++ "))?.slice(4).split("\t")[0];
    const oldPath = lines.find((line) => line.startsWith("--- "))?.slice(4).split("\t")[0];
    if (renamed) name = decodeDiffPath(renamed.replace(/^(rename|copy) to /, ""));
    else if (newPath && newPath !== "/dev/null") name = decodeDiffPath(newPath).slice(2);
    else if (oldPath) name = decodeDiffPath(oldPath).slice(2);

    const hunks = [];
    let currentHunk = null;
    let oldLine = 0;
    let newLine = 0;
    let added = 0;
    let removed = 0;
    let lineCount = 0;
    let change = "modified";

    for (const line of lines.slice(1)) {
      if (line.startsWith("@@")) {
        const hunkMatch = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);
        oldLine = hunkMatch ? parseInt(hunkMatch[1], 10) : 0;
        newLine = hunkMatch ? parseInt(hunkMatch[2], 10) : 0;
        currentHunk = { header: line, lines: [] };
        hunks.push(currentHunk);
      } else if (!currentHunk) {
        if (line.startsWith("new file mode ") || line === "--- /dev/null") change = "added";
        else if (line.startsWith("deleted file mode ") || line === "+++ /dev/null") change = "deleted";
      } else if (currentHunk) {
        if (line.startsWith("+")) {
          currentHunk.lines.push({ type: "+", text: line.slice(1), newNum: newLine++ });
          added++;
          lineCount++;
        } else if (line.startsWith("-")) {
          currentHunk.lines.push({ type: "-", text: line.slice(1), oldNum: oldLine++ });
          removed++;
          lineCount++;
        } else if (line.startsWith(" ")) {
          currentHunk.lines.push({ type: " ", text: line.slice(1), oldNum: oldLine++, newNum: newLine++ });
          lineCount++;
        }
      }
    }

    const metadata = hunks.length === 0 ? lines.slice(1).filter(Boolean).join("\n") : "";
    files.push({ name, hunks, metadata, added, removed, lineCount, change });
  }

  return files;
}

document.getElementById("close-diff").addEventListener("click", () => {
  document.getElementById("diff-dialog").close();
});

document.getElementById("diff-dialog").addEventListener("close", () => {
  diffRenderToken++;
  diffSessionToken++;
  diffCardId = null;
  document.getElementById("diff-commit-select").innerHTML = "";
  document.getElementById("diff-container").innerHTML = "";
  document.getElementById("diff-file-tree").innerHTML = "";
});

document.getElementById("diff-dialog").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    document.getElementById("diff-dialog").close();
  }
});

// --- Utils ---

// esc escapes a string for safe interpolation in HTML, including
// attribute values (quotes must be escaped there).
const ESC_CHARS = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function esc(s) {
  const value = String(s ?? "");
  const pattern = /[&<>"']/g;
  let match = pattern.exec(value);
  if (!match) return value;

  let html = "";
  let start = 0;
  do {
    html += value.slice(start, match.index) + ESC_CHARS[match[0]];
    start = match.index + 1;
  } while ((match = pattern.exec(value)));
  return html + value.slice(start);
}

// formatCost renders a card's cumulative agent cost as a dollar amount, or an
// empty string when there is nothing to show yet. Sub-cent costs keep more
// precision so an early, cheap turn is not rounded away to "$0.00".
function formatCost(cost) {
  const n = Number(cost);
  if (!n || n <= 0) return "";
  const decimals = n < 1 ? 3 : 2;
  return "$" + n.toFixed(decimals);
}

// prLabel renders a pull request URL as a short "PR #<n>" label by pulling the
// number out of a GitHub-style .../pull/<n> path. When the URL has no such
// number (an unexpected shape), it falls back to a plain "PR" so the link
// still shows something meaningful.
function prLabel(url) {
  const m = String(url ?? "").match(/\/pull\/(\d+)/);
  return m ? `PR #${m[1]}` : "PR";
}

// --- Keyboard shortcuts ---

document.getElementById("btn-new-task").addEventListener("click", openNewTaskDialog);

document.addEventListener("keydown", (e) => {
  if (e.key !== "n" && e.key !== "N") return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.matches("input, textarea, select")) return;
  // A side-by-side session leaves the board usable, but keys typed in the
  // terminal belong to the agent.
  if (e.target.closest?.("dialog")) return;
  if (document.querySelector("dialog[open]:not(.dialog-side)")) return;

  e.preventDefault();
  openNewTaskDialog();
});

// --- Init ---

// Cache the home directory so project paths can be shown with a "~" prefix.
API.browse().then((d) => { homeDir = d.path; }).catch(() => {});

refresh();
connectSSE();
