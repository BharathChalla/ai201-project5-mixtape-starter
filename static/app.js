const API_BASE = window.API_BASE_URL || "";

const state = {
  userId: null,
  playlists: [],
};

const $ = (selector) => document.querySelector(selector);

function formatDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

async function api(path, options) {
  const res = await fetch(`${API_BASE}${path}`, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function switchToTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  $(`.tab-btn[data-tab="${tabName}"]`).classList.add("active");
  $(`#tab-${tabName}`).classList.add("active");
  if (tabName === "stats") refreshStatsTab();
  if (tabName === "feed") refreshFeedTab();
}

function setupTabs() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchToTab(btn.dataset.tab));
  });
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

async function loadUsers() {
  const users = await api("/users/");
  const select = $("#user-select");
  select.innerHTML = users.map((u) => `<option value="${u.id}">${u.username}</option>`).join("");
  state.userId = users[0]?.id || null;
  select.addEventListener("change", () => {
    state.userId = select.value;
    refreshStatsTab();
    refreshFeedTab();
  });
}

function selectUserByUsername(username) {
  const select = $("#user-select");
  const option = Array.from(select.options).find((o) => o.textContent === username);
  if (!option) return false;
  select.value = option.value;
  select.dispatchEvent(new Event("change"));
  return true;
}

// ---------------------------------------------------------------------------
// Songs
// ---------------------------------------------------------------------------

function songActionsHtml(song) {
  const playlistOptions = state.playlists
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
    .join("");
  return `
    <div class="song-actions" data-song-id="${song.id}">
      <select class="rate-score">
        ${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${n} ★</option>`).join("")}
      </select>
      <button class="rate-btn">Rate</button>
      <button class="listen-btn">Listen</button>
      <select class="playlist-choice">${playlistOptions}</select>
      <button class="add-to-playlist-btn">Add to playlist</button>
      <span class="action-status"></span>
    </div>`;
}

function renderSongGrid(songs) {
  const container = $("#songs-list");
  if (!songs.length) {
    container.innerHTML = `<p class="empty-state">No matching songs.</p>`;
    return;
  }
  container.innerHTML = songs
    .map(
      (s) => `
      <div class="song-card">
        <div class="title">${escapeHtml(s.title)}</div>
        <div class="artist">${escapeHtml(s.artist)}${s.genre ? ` · ${escapeHtml(s.genre)}` : ""}</div>
        <div class="tags">${s.tags.map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`).join("")}</div>
        ${songActionsHtml(s)}
      </div>`
    )
    .join("");

  container.querySelectorAll(".song-actions").forEach((el) => {
    const songId = el.dataset.songId;
    const status = el.querySelector(".action-status");

    el.querySelector(".rate-btn").addEventListener("click", async () => {
      const score = Number(el.querySelector(".rate-score").value);
      try {
        await api(`/songs/${songId}/rate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: state.userId, score }),
        });
        status.textContent = `Rated ${score}★`;
      } catch (err) {
        status.textContent = err.message;
      }
    });

    el.querySelector(".listen-btn").addEventListener("click", async () => {
      try {
        await api(`/songs/${songId}/listen`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: state.userId }),
        });
        status.textContent = "Listen recorded";
        refreshStatsTab();
      } catch (err) {
        status.textContent = err.message;
      }
    });

    el.querySelector(".add-to-playlist-btn").addEventListener("click", async () => {
      const playlistId = el.querySelector(".playlist-choice").value;
      if (!playlistId) {
        status.textContent = "Create a playlist first";
        return;
      }
      try {
        await api(`/playlists/${playlistId}/songs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ song_id: songId, added_by: state.userId }),
        });
        status.textContent = "Added to playlist";
      } catch (err) {
        status.textContent = err.message;
      }
    });
  });
}

async function runSearch(query) {
  const status = $("#search-status");
  try {
    const result = await api(`/songs/search?q=${encodeURIComponent(query)}`);
    status.textContent = `${result.count} result${result.count === 1 ? "" : "s"}`;
    renderSongGrid(result.results);
  } catch (err) {
    status.textContent = err.message;
  }
}

function setupSearchForm() {
  $("#search-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await runSearch($("#search-input").value.trim());
  });
}

// ---------------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------------

async function loadPlaylists() {
  state.playlists = await api("/playlists/");
  $("#playlist-select").innerHTML = state.playlists
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`)
    .join("");
}

function setupCreatePlaylistForm() {
  $("#create-playlist-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const status = $("#create-playlist-status");
    const data = new FormData(form);
    try {
      await api("/playlists/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: data.get("name"),
          created_by: state.userId,
          is_collaborative: data.get("is_collaborative") === "on",
        }),
      });
      status.textContent = "Created!";
      form.reset();
      await loadPlaylists();
    } catch (err) {
      status.textContent = err.message;
    }
  });
}

function renderPlaylistSongs(songs) {
  const el = $("#playlist-songs");
  if (!songs.length) {
    el.innerHTML = `<li class="empty-state">This playlist has no songs yet.</li>`;
    return;
  }
  el.innerHTML = songs
    .map(
      (s) => `
      <li>
        <span class="primary-text">${escapeHtml(s.title)} — ${escapeHtml(s.artist)}</span>
      </li>`
    )
    .join("");
}

async function viewPlaylist(playlistId) {
  if (!playlistId) return;
  const result = await api(`/playlists/${playlistId}/songs`);
  renderPlaylistSongs(result.songs);
}

function setupViewPlaylistButton() {
  $("#view-playlist-btn").addEventListener("click", () => viewPlaylist($("#playlist-select").value));
}

function selectPlaylistByName(name) {
  const playlist = state.playlists.find((p) => p.name === name);
  if (!playlist) return null;
  $("#playlist-select").value = playlist.id;
  return playlist.id;
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

function renderNotifications(notifications) {
  const el = $("#notifications-list");
  if (!notifications.length) {
    el.innerHTML = `<li class="empty-state">No notifications yet.</li>`;
    return;
  }
  el.innerHTML = notifications
    .map(
      (n) => `
      <li class="notification-item ${n.read ? "" : "unread"}" data-id="${n.id}">
        <span class="primary-text">${escapeHtml(n.body)}</span>
        <span class="secondary-text">
          ${formatDate(n.created_at)}
          ${n.read ? "" : `<button class="mark-read-btn">Mark read</button>`}
        </span>
      </li>`
    )
    .join("");

  el.querySelectorAll(".mark-read-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      const li = e.target.closest(".notification-item");
      await api(`/users/notifications/${li.dataset.id}/read`, { method: "POST" });
      await refreshStatsTab();
    });
  });
}

async function refreshStatsTab() {
  if (!state.userId) return;
  const [streak, notifData] = await Promise.all([
    api(`/users/${state.userId}/streak`),
    api(`/users/${state.userId}/notifications`),
  ]);
  $("#stat-streak").textContent = streak.streak;
  renderNotifications(notifData.notifications);
}

function setupNotificationsRefresh() {
  $("#notifications-refresh-btn").addEventListener("click", refreshStatsTab);
}

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------

function renderFriendActivity(el, entries, emptyText) {
  if (!entries.length) {
    el.innerHTML = `<li class="empty-state">${emptyText}</li>`;
    return;
  }
  el.innerHTML = entries
    .map(
      (e) => `
      <li>
        <span class="primary-text">${escapeHtml(e.friend.username)} — ${escapeHtml(e.song.title)}</span>
        <span class="secondary-text">${formatDate(e.listened_at)}</span>
      </li>`
    )
    .join("");
}

async function refreshFeedTab() {
  if (!state.userId) return;
  const [listeningNow, activity] = await Promise.all([
    api(`/feed/${state.userId}/listening-now`),
    api(`/feed/${state.userId}/activity`),
  ]);
  renderFriendActivity($("#listening-now-list"), listeningNow.feed, "No friends listening right now.");
  renderFriendActivity($("#activity-list"), activity.feed, "No recent friend activity.");
}

function setupFeedRefresh() {
  $("#feed-refresh-btn").addEventListener("click", refreshFeedTab);
}

// ---------------------------------------------------------------------------
// Demo shortcuts — one click to set up each bug's demo scenario
// ---------------------------------------------------------------------------

const DEMOS = {
  "dup-search": async () => {
    switchToTab("songs");
    $("#search-input").value = "Crown Heights";
    await runSearch("Crown Heights");
  },
  "last-song": async () => {
    switchToTab("playlists");
    const playlistId = selectPlaylistByName("Late Night Vibes");
    await viewPlaylist(playlistId);
  },
  "notify-setup": async () => {
    selectUserByUsername("darius");
    switchToTab("songs");
    $("#search-input").value = "Midnight";
    await runSearch("Midnight");
  },
  "notify-check": () => {
    selectUserByUsername("nova");
    switchToTab("stats");
  },
  "stale-feed": () => {
    selectUserByUsername("darius");
    switchToTab("feed");
  },
};

function setupDemoShortcuts() {
  document.querySelectorAll(".demo-btn").forEach((btn) => {
    btn.addEventListener("click", () => DEMOS[btn.dataset.demo]?.());
  });
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init() {
  $("#api-target").textContent = `API: ${API_BASE || window.location.origin}`;
  setupTabs();
  setupSearchForm();
  setupCreatePlaylistForm();
  setupViewPlaylistButton();
  setupNotificationsRefresh();
  setupFeedRefresh();
  setupDemoShortcuts();
  await loadUsers();
  await loadPlaylists();
  await refreshStatsTab();
}

init();
