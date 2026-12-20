// GitHub Sub-issue Navigator — content script
(() => {
  const PANEL_ID = "gsn-panel";
  const ISSUE_RE = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/;
  const CHEVRON = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z"/></svg>';
  const LOCATE = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">' +
    '<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1" fill="currentColor"/><path d="M8 .75v2.5M8 12.75v2.5M.75 8h2.5M12.75 8h2.5"/></svg>';
  let lastKey = "";
  let collapsed = false;
  let pos = null;

  chrome.storage?.sync?.get(["gsnCollapsed", "gsnPos"], (v) => {
    collapsed = !!v.gsnCollapsed;
    pos = v.gsnPos || null;
    schedule();
  });

  const refKey = (r) => `${r.owner}/${r.repo}#${r.num}`.toLowerCase();
  const refParam = (r) => `${r.owner}|${r.repo}|${r.num}`;

  function parseIssueParam(v) {
    const [owner, repo, num] = (v || "").split("|");
    return owner && repo && /^\d+$/.test(num || "") ? { owner, repo, num } : null;
  }

  function parseIssueLink(a) {
    let u;
    try { u = new URL(a.getAttribute("href"), location.origin); } catch { return null; }
    if (u.origin !== location.origin) return null;
    const m = u.pathname.match(ISSUE_RE);
    return m ? { owner: m[1], repo: m[2], num: m[3] } : null;
  }

  // leading [...] groups minus the Japanese ones: "[Seed data] [CR][機能名] タイトル…" -> "[Seed data] [CR]"
  const GROUP_RE = /\s*(?:\[[^\]]+\]|【[^】]+】|［[^］]+］)/y;
  const JA_RE = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ]/; // kana, kanji, half-width kana
  function shortTitle(t) {
    let keep = "", m;
    GROUP_RE.lastIndex = 0;
    while ((m = GROUP_RE.exec(t))) if (!JA_RE.test(m[0])) keep += m[0];
    return keep.trim() || t;
  }

  // ---------- current issue detection ----------
  // mode "issue": /owner/repo/issues/N, `?issue=o|r|n` = issue opened in GitHub's side panel
  // mode "pane":  project view, `?pane=issue&issue=o|r|n` = the issue shown in the project pane
  function currentIssue() {
    const url = new URL(location.href);
    const param = parseIssueParam(url.searchParams.get("issue"));
    const m = location.pathname.match(ISSUE_RE);
    if (m) return { owner: m[1], repo: m[2], num: m[3], mode: "issue", active: param };
    if (param) return { ...param, mode: "pane", active: null };
    return null;
  }

  // ---------- GitHub's own Sub-issues block ----------
  function headerNum(h) {
    const t = h.querySelector('[class*="issueNumberText"]')?.textContent || h.textContent || "";
    const all = [...t.matchAll(/#(\d+)/g)];
    return all.length ? all[all.length - 1][1] : null;
  }

  // Issue number shown in the header of the issue viewer that contains `el`
  // (the page itself and the side panel each render their own viewer).
  function viewerIssueNum(el) {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const h = n.querySelector('[data-testid="issue-header"]');
      if (h) return headerNum(h);
    }
    return null;
  }

  // issue numbers shown by the issue viewers on the page (the page itself, GitHub's side panel)
  const viewerNums = () => [...document.querySelectorAll('[data-testid="issue-header"]')].map(headerNum);
  const subIssueLists = () => [...document.querySelectorAll('[data-testid="sub-issues-issue-container"]')];

  function findSubIssueSection(cur) {
    const conts = subIssueLists();
    if (conts.length) {
      const nums = conts.map(viewerIssueNum);
      let i = nums.indexOf(cur.num);
      if (i < 0) i = nums.indexOf(null);
      return i >= 0 ? conts[i] : null;
    }

    // older markup: heading / button whose text starts with "Sub-issues".
    // Skip our own panel (its title is "Sub-issues của #…") and never climb up to a block that holds the
    // whole issue, otherwise links in the description would count as sub-issues.
    for (const el of document.querySelectorAll("h2, h3, h4, button, span")) {
      if (el.closest("#" + PANEL_ID)) continue;
      const t = (el.textContent || "").trim();
      if (!/^Sub-?issues\b/i.test(t) || t.length > 40) continue;
      let node = el;
      for (let i = 0; i < 8 && node; i++) {
        node = node.parentElement;
        if (!node || node === document.body || node.querySelector('[data-testid="issue-header"], [data-testid="issue-body"]')) break;
        if (node.querySelector('a[href*="/issues/"]')) return node;
      }
    }
    return null;
  }

  // GitHub's own link to `it` in a Sub-issues list on the page: clicking it opens the side panel the way GitHub does.
  // The title link is the longest one (a row may also link its "#123").
  function nativeLink(cur, it) {
    const lists = subIssueLists();
    if (!lists.length) {
      const sec = findSubIssueSection(cur);
      if (sec) lists.push(sec);
    }
    let best = null;
    for (const sec of lists) {
      for (const a of sec.querySelectorAll('a[href*="/issues/"]')) {
        const r = parseIssueLink(a);
        if (r && refKey(r) === it.key && a.textContent.trim().length > (best ? best.textContent.trim().length : 0)) best = a;
      }
    }
    return best;
  }

  // GitHub's Sub-issues list of an issue shown on the page changed (sub-issue added, removed, closed…):
  // fetch that issue again.
  const nativeSigs = new Map(); // issue key -> what its list looked like
  function watchNative(refs) {
    const lists = subIssueLists();
    for (const ref of refs) {
      const sec = lists.find((c) => viewerIssueNum(c) === ref.num);
      if (!sec) continue;
      const key = refKey(ref);
      const sig = sec.textContent + [...sec.querySelectorAll("svg[class]")].map((s) => s.getAttribute("class")).join();
      const old = nativeSigs.get(key);
      nativeSigs.set(key, sig);
      if (old !== undefined && old !== sig) refresh(key, 3000);
    }
  }

  // Smooth-scroll the page to GitHub's Sub-issues block, then flash it once the scroll has settled.
  function scrollToNative() {
    const cur = currentIssue();
    const sec = cur && findSubIssueSection(cur);
    if (!sec) return;
    sec.style.scrollMarginTop = "80px"; // clear GitHub's sticky issue header
    sec.scrollIntoView({ behavior: "smooth", block: "start" });
    let done = false;
    const flash = () => {
      if (done) return;
      done = true;
      document.removeEventListener("scrollend", flash, true);
      sec.classList.remove("gsn-flash");
      void sec.offsetWidth; // restart the animation on repeated clicks
      sec.classList.add("gsn-flash");
      setTimeout(() => sec.classList.remove("gsn-flash"), 1600);
    };
    document.addEventListener("scrollend", flash, true);
    setTimeout(flash, 1200); // already in view -> no scrollend
  }

  // ---------- issue data ----------
  // Every issue of the tree is read from `/owner/repo/issues/N/secondary_view`, the JSON GitHub's issue page loads
  // itself (same origin, the user's cookies, no API token): the issue's parent, its sub-issues (title, state,
  // assignees, progress) and its Project items (Status value + option color). Without `markAsRead` it leaves
  // notifications alone.
  // The tree is followed up from the current issue to the one without a parent, then down from there.
  // Issues are kept in chrome.storage.local, so after F5 the tree shows at once and is refreshed in the
  // background when older than NODE_TTL.
  const NODE_TTL = 120000;
  const CONCURRENCY = 4;
  const STORE = "gsnNodes";
  const KEEP = 2000;
  const MAX_DEPTH = 12; // GitHub nests sub-issues 8 levels deep at most
  // issue key -> { owner, repo, num, key, title, state, assignees, total, done, parent, kids, more, status, at, seen, busy }
  // parent: key, null = root, undefined = not known yet; kids: keys, undefined = not known yet
  // status: object, null = in no project, undefined = never loaded; at = when the issue itself was fetched
  const nodes = new Map();
  const queue = [];
  let running = 0;
  let ready = false; // stored issues read (or no storage)
  let saveTimer = null;

  try {
    chrome.storage.local.get(STORE, (v) => {
      for (const [key, e] of Object.entries(v?.[STORE] || {})) {
        if (!nodes.has(key)) nodes.set(key, { ...e, key, busy: false });
      }
      ready = true;
      schedule();
    });
    chrome.storage.local.remove("gsnStatus"); // Status cache of the previous version
  } catch {
    ready = true; // no extension storage (page without the extension context)
  }

  function saveNodes() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const keep = [...nodes.values()].filter((n) => n.title).sort((a, b) => b.seen - a.seen).slice(0, KEEP);
      const out = {};
      for (const { key, busy, dirty, ...n } of keep) out[key] = n;
      try { chrome.storage.local.set({ [STORE]: out }); } catch {} // extension reloaded: context gone
    }, 1000);
  }

  function upsert(ref) {
    const key = refKey(ref);
    let n = nodes.get(key);
    if (!n) {
      n = { owner: ref.owner, repo: ref.repo, num: String(ref.num), key, title: "", state: "open", at: 0, seen: 0 };
      nodes.set(key, n);
    }
    return n;
  }

  function refOf(x) {
    const owner = x?.repository?.owner?.login, repo = x?.repository?.name;
    if (owner && repo && x.number != null) return { owner, repo, num: String(x.number) };
    try {
      const m = new URL(x.url).pathname.match(ISSUE_RE);
      if (m) return { owner: m[1], repo: m[2], num: m[3] };
    } catch {}
    return null;
  }

  function stateOf(state, reason) {
    if (!/closed/i.test(state || "")) return "open";
    return /not_planned|duplicate/i.test(reason || "") ? "skipped" : "closed";
  }

  const avatar = (u) => (u ? u + (u.includes("?") ? "&" : "?") + "s=40" : "");

  // What an issue's JSON tells about one of its relatives (a sub-issue or the parent).
  function learn(x) {
    const ref = refOf(x);
    if (!ref) return null;
    const n = upsert(ref);
    if (x.title) n.title = x.title;
    if (x.state) n.state = stateOf(x.state, x.stateReason);
    if (x.subIssuesSummary) {
      n.total = x.subIssuesSummary.total || 0;
      n.done = x.subIssuesSummary.completed || 0;
    }
    const people = x.assignees || x.assignedActors;
    if (people) {
      n.assignees = (people.edges ? people.edges.map((e) => e?.node) : people.nodes || [])
        .filter(Boolean)
        .map((u) => ({ src: avatar(u.avatarUrl), name: u.login || u.name || "" }));
    }
    n.seen = Date.now();
    return n;
  }

  function pickStatus(items) {
    const list = items?.edges ? items.edges.map((e) => e?.node) : items?.nodes || [];
    for (const n of list) {
      const v = n?.fieldValueByName;
      if (!n || n.isArchived || !v?.name) continue;
      return { name: v.name, color: String(v.color || "GRAY").toUpperCase(), project: n.project?.title || "" };
    }
    return null;
  }

  function absorb(n, iss) {
    if (iss.title) n.title = iss.title;
    if (iss.state) n.state = stateOf(iss.state, iss.stateReason);
    if (iss.subIssuesSummary) {
      n.total = iss.subIssuesSummary.total || 0;
      n.done = iss.subIssuesSummary.completed || 0;
    }
    n.parent = (iss.parent && learn(iss.parent)?.key) || null;
    if (iss.subIssues) {
      const kids = (iss.subIssues.nodes || []).map(learn).filter((k) => k && k !== n);
      for (const k of kids) k.parent = n.key;
      n.kids = kids.map((k) => k.key);
      const count = iss.subIssuesConnection?.totalCount ?? n.total ?? 0;
      n.more = Math.max(0, count - n.kids.length);
    } else { // no list in the response: keep the last one, count the rest
      n.kids = n.kids || [];
      n.more = Math.max(0, (n.total || 0) - n.kids.length);
    }
    n.status = pickStatus(iss.projectItems);
  }

  async function fetchIssue(n) {
    const r = await fetch(`${issueHref(n)}/secondary_view`, {
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest", "GitHub-Verified-Fetch": "true" },
      credentials: "same-origin",
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const iss = (await r.json())?.data?.repository?.issue;
    if (!iss) throw new Error("no issue in the response");
    return iss;
  }

  function pump() {
    while (running < CONCURRENCY && queue.length) {
      const n = queue.shift();
      running++;
      fetchIssue(n)
        .then((iss) => absorb(n, iss))
        .catch(() => {
          // no access, deleted, network: keep what is known, stop the loading marks
          if (n.parent === undefined) n.parent = null;
          if (!n.kids) { n.kids = []; n.more = n.total || 0; }
          if (n.status === undefined) n.status = null;
        })
        .finally(() => {
          n.at = n.seen = Date.now();
          n.busy = false;
          if (n.dirty) { n.dirty = false; n.at = 0; }
          running--;
          saveNodes();
          schedule();
          pump();
        });
    }
  }

  // Queue a fetch of `n` when it was never fetched or is stale; `urgent` ones (the way up to the root) go first.
  function want(n, urgent) {
    if (!ready || n.busy || (n.at && Date.now() - n.at < NODE_TTL)) return;
    n.busy = true;
    if (urgent) queue.unshift(n);
    else queue.push(n);
    pump();
  }

  // Fetch an issue again: now, or `minGap` ms after its last fetch. Its row keeps what it shows meanwhile.
  function refresh(key, minGap = 0) {
    const n = key && nodes.get(key);
    if (!n) return;
    if (n.busy) { n.dirty = true; return; }
    const due = Math.max(0, n.at + minGap - Date.now());
    n.at = Math.min(n.at, Date.now() - NODE_TTL + due);
    setTimeout(schedule, due + 20);
  }

  // Follow the parents up from `key`. While a parent is still being fetched, the highest issue known so far
  // stands in for the root.
  function findRoot(key) {
    const path = new Set();
    for (let k = key; ;) {
      path.add(k);
      const n = nodes.get(k);
      want(n, true);
      if (!n.parent || path.has(n.parent) || path.size > MAX_DEPTH || !nodes.has(n.parent)) return k;
      k = n.parent;
    }
  }

  // ---------- link building ----------
  // A row's href (Ctrl/middle click -> new tab) is the issue itself; a left click opens it in a panel instead.
  const issueHref = (it) => `${location.origin}/${it.owner}/${it.repo}/issues/${it.num}`;

  function panelHref(cur, it) {
    if (cur.mode === "pane") {
      const u = new URL(location.href);
      u.searchParams.set("pane", "issue");
      u.searchParams.set("issue", refParam(it));
      u.searchParams.delete("itemId");
      return u.toString();
    }
    return `${location.origin}/${cur.owner}/${cur.repo}/issues/${cur.num}?issue=${encodeURIComponent(refParam(it))}`;
  }

  // ---------- opening an issue ----------
  // Push the URL and let GitHub's router react to it as on Back / Forward: the side panel opens or closes without
  // reloading the page. GitHub remounts its app for it (new <body>), so this is only for issues missing from
  // the Sub-issues lists on the page.
  function softNav(href) {
    history.pushState(history.state, "", href);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  }

  let navWatch = null;
  function openItem(cur, it) {
    const own = it.key === refKey(cur); // the page's own issue: close the side panel
    if (cur.mode !== "issue") { // the project pane does not follow pushState
      if (!own) location.assign(panelHref(cur, it));
      return;
    }
    const href = own ? issueHref(cur) : panelHref(cur, it);
    clearInterval(navWatch);
    const shows = () => {
      const nums = viewerNums();
      return own ? nums.length <= 1 : nums.filter((n) => n === it.num).length > (it.num === cur.num ? 1 : 0);
    };
    if (shows()) return;
    // GitHub's own link when the issue is in a Sub-issues list on the page, else the URL is pushed.
    // Stop watching once the issue shows or the user went elsewhere; load the URL only if GitHub did nothing.
    const before = location.href;
    const x = scrollX, y = scrollY; // the remount after softNav scrolls the page to the top
    const a = !own && nativeLink(cur, it);
    if (a) a.click();
    else softNav(href);
    let soft = !a, ticks = 0;
    navWatch = setInterval(() => {
      ticks++;
      if (shows()) {
        clearInterval(navWatch);
        if (soft && (scrollX !== x || scrollY !== y)) scrollTo(x, y);
        return;
      }
      if (!soft) {
        if (location.href !== before) { clearInterval(navWatch); return; } // GitHub took the link
        if (ticks >= 15) { soft = true; ticks = 0; softNav(href); }
        return;
      }
      if (location.href !== href) { clearInterval(navWatch); return; }
      if (ticks >= 40) { clearInterval(navWatch); location.assign(href); }
    }, 100);
  }

  // ---------- panel ----------
  // GitHub may swap the whole <body> (Turbo visit, app remount after Back / Forward): the panel is put back into
  // the new one, and copies of it restored from a page snapshot (rows without handlers) are dropped.
  let panelEl = null;
  function ensurePanel() {
    for (const el of document.querySelectorAll("#" + PANEL_ID)) if (el !== panelEl) el.remove();
    if (panelEl) {
      if (!panelEl.isConnected) {
        document.body.appendChild(panelEl);
        scrolledTo = ""; // the list lost its scroll position
        lastKey = "";
      }
      return panelEl;
    }
    const p = (panelEl = document.createElement("div"));
    p.id = PANEL_ID;
    p.innerHTML = `
      <div class="gsn-head">
        <span class="gsn-title">Sub-issues</span>
        <span class="gsn-count"></span>
        <button class="gsn-btn gsn-locate" title="Cuộn tới Sub-issues trên trang">${LOCATE}</button>
        <button class="gsn-btn gsn-refresh" title="Tải lại">↻</button>
        <button class="gsn-btn gsn-toggle" title="Thu gọn / mở rộng">–</button>
      </div>
      <input class="gsn-search" placeholder="Lọc theo tiêu đề hoặc #số…" />
      <div class="gsn-body"></div>`;
    document.body.appendChild(p);

    p.querySelector(".gsn-toggle").onclick = (e) => {
      e.stopPropagation();
      collapsed = !collapsed;
      chrome.storage?.sync?.set({ gsnCollapsed: collapsed });
      applyCollapsed(p);
      if (!collapsed) { scrolledTo = ""; lastKey = ""; schedule(); } // bring the viewed issue's row in sight
    };
    p.querySelector(".gsn-refresh").onclick = (e) => {
      e.stopPropagation();
      for (const n of nodes.values()) {
        if (n.busy) n.dirty = true;
        else n.at = 0;
      }
      lastKey = "";
      render();
    };
    p.querySelector(".gsn-locate").onclick = (e) => { e.stopPropagation(); scrollToNative(); };
    p.querySelector(".gsn-search").oninput = () => applyFilter(p);

    const body = p.querySelector(".gsn-body");
    body.addEventListener("click", (e) => {
      const row = e.target.closest(".gsn-item");
      if (!row) return;
      const it = shown.get(row.dataset.key);
      const onCaret = !!e.target.closest(".gsn-caret") && it?.expanded != null;
      if (!it || it.placeholder || onCaret) {
        e.preventDefault();
        if (onCaret) toggleBranch(it);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return; // browser opens the issue in a new tab
      e.preventDefault();
      openItem(shownCur, it);
    });
    body.addEventListener("auxclick", (e) => {
      if (e.target.closest(".gsn-caret:not(:empty), .gsn-placeholder")) e.preventDefault();
    });

    // drag by header
    const head = p.querySelector(".gsn-head");
    let drag = null;
    head.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      drag = { dx: e.clientX - p.offsetLeft, dy: e.clientY - p.offsetTop };
      e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      p.style.left = Math.max(0, e.clientX - drag.dx) + "px";
      p.style.top = Math.max(0, e.clientY - drag.dy) + "px";
    });
    window.addEventListener("mouseup", () => {
      if (!drag) return;
      drag = null;
      pos = { left: p.style.left, top: p.style.top };
      chrome.storage?.sync?.set({ gsnPos: pos });
    });
    if (pos) { p.style.left = pos.left; p.style.top = pos.top; }
    applyCollapsed(p);
    return p;
  }

  function applyCollapsed(p) {
    p.classList.toggle("gsn-collapsed", collapsed);
    p.querySelector(".gsn-toggle").textContent = collapsed ? "+" : "–";
  }

  function applyFilter(p) {
    const q = p.querySelector(".gsn-search").value.trim().toLowerCase();
    p.querySelectorAll(".gsn-item").forEach((el) => {
      el.classList.toggle("gsn-hidden", !!q && !el.dataset.search.includes(q));
    });
  }

  // ---------- expand / collapse ----------
  // Every branch is open unless the user closed it. Reopening a branch reopens its whole subtree, and the way down
  // to the issue being viewed is opened each time that issue changes. Kept per tree for the tab's session, so
  // closed branches survive the reload a click in the project pane does.
  const CLOSED_STORE = "gsnClosedTrees"; // root key -> closed branch keys, last 20 trees
  const closedSet = new Set();
  let treeRoot = "";
  let revealed = ""; // issue whose way down was last opened

  const readClosed = () => {
    try { return JSON.parse(sessionStorage.getItem(CLOSED_STORE) || "{}") || {}; } catch { return {}; }
  };

  function useTree(root) {
    if (root === treeRoot) return;
    treeRoot = root;
    revealed = "";
    closedSet.clear();
    const keys = readClosed()[root];
    if (Array.isArray(keys)) for (const k of keys) closedSet.add(k);
  }

  function saveClosed() {
    if (nodes.get(treeRoot)?.parent !== null) return; // still on the way up: not the real root
    const all = readClosed();
    delete all[treeRoot];
    if (closedSet.size) all[treeRoot] = [...closedSet];
    const roots = Object.keys(all);
    for (const k of roots.slice(0, Math.max(0, roots.length - 20))) delete all[k];
    try { sessionStorage.setItem(CLOSED_STORE, JSON.stringify(all)); } catch {}
  }

  function descendants(key, out = new Set()) {
    for (const k of nodes.get(key)?.kids || []) {
      if (out.has(k)) continue;
      out.add(k);
      descendants(k, out);
    }
    return out;
  }

  function toggleBranch(it) {
    if (closedSet.has(it.key)) {
      closedSet.delete(it.key);
      for (const k of descendants(it.key)) closedSet.delete(k);
    } else closedSet.add(it.key);
    saveClosed();
    render();
  }

  // Open every branch from the root down to `key`; false while `key` is not known to be in the tree.
  function reveal(key) {
    const path = [];
    for (let k = key; k && path.length <= MAX_DEPTH; k = nodes.get(k)?.parent) {
      if (k === treeRoot) {
        for (const p of path) closedSet.delete(p);
        saveClosed();
        return true;
      }
      path.push(k);
    }
    return false;
  }

  // Rows of the tree under `root`, depth first, branches open unless closed by the user.
  function flatten(root) {
    const out = [];
    const seen = new Set();
    const visit = (key, depth) => {
      const n = nodes.get(key);
      if (!n || seen.has(key) || depth > MAX_DEPTH) return;
      seen.add(key);
      want(n);
      const hasKids = n.kids ? n.kids.length > 0 || n.more > 0 : n.total > 0;
      const open = hasKids && (depth === 0 || !closedSet.has(key));
      out.push({
        key, owner: n.owner, repo: n.repo, num: n.num, title: n.title, state: n.state, assignees: n.assignees,
        status: n.status, depth, expanded: hasKids && depth > 0 ? open : null, progress: n.total ? `${n.done || 0}/${n.total}` : "",
      });
      if (!open) return;
      if (!n.kids) { out.push({ key: key + ":loading", depth: depth + 1, placeholder: true }); return; }
      for (const k of n.kids) visit(k, depth + 1);
      if (n.more) out.push({ key: key + ":more", depth: depth + 1, placeholder: true, text: `… còn ${n.more} sub-issue` });
    };
    visit(root, 0);
    return out;
  }

  // ---------- rows ----------
  let shown = new Map(); // key -> item currently in the panel, for the click handler
  let shownCur = null;
  let shownRoot = "";
  let shownActive = "";
  let scrolledTo = ""; // issue the panel last scrolled to

  const namesOf = (i) => (i.assignees || []).map((u) => u.name || u.src).join(", ");
  const statusSig = (i) =>
    i.status === undefined ? "?" : i.status ? `${i.status.color}/${i.status.name}/${i.status.project}` : "";
  const rowSig = (i) =>
    `${i.key}:${i.depth}:${i.state}:${i.expanded}:${i.progress}:${statusSig(i)}:${namesOf(i)}:${i.title}:${i.text || ""}`;

  function createRow() {
    const a = document.createElement("a");
    a.className = "gsn-item";
    a.innerHTML = '<span class="gsn-indent"></span><span class="gsn-caret"></span><span class="gsn-dot"></span>' +
      '<span class="gsn-num"></span><span class="gsn-text"></span><span class="gsn-prog"></span><span class="gsn-avatars"></span>';
    return a;
  }

  // active: the issue being viewed (side panel, else the page); current: the page's issue behind a side panel
  function updateRow(el, it, activeKey, pageKey) {
    const active = it.key === activeKey;
    const current = !active && it.key === pageKey;
    const sig = rowSig(it) + (active ? ":active" : current ? ":current" : "");
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.dataset.key = it.key;
    const q = (s) => el.querySelector(s);
    q(".gsn-indent").innerHTML = '<span class="gsn-guide"></span>'.repeat(it.depth);
    if (it.placeholder) {
      el.classList.add("gsn-placeholder");
      el.classList.toggle("gsn-loading", !it.text);
      el.dataset.search = "";
      q(".gsn-text").textContent = it.text || "Đang tải…";
      return;
    }
    el.href = issueHref(it);
    const names = (it.assignees || []).map((u) => u.name).filter(Boolean).join(", ");
    const st = it.status;
    el.title = `${it.owner}/${it.repo}#${it.num}\n${it.title}` +
      (st ? `\nStatus: ${st.name}` + (st.project ? ` (${st.project})` : "") : "") +
      (names ? `\nAssignee: ${names}` : "");
    el.dataset.search = `#${it.num} ${it.title} ${st ? st.name : ""} ${names}`.toLowerCase();
    el.classList.remove("gsn-open", "gsn-closed", "gsn-skipped");
    el.classList.add("gsn-" + it.state);
    el.classList.toggle("gsn-active", active);
    el.classList.toggle("gsn-current", current);
    el.classList.toggle("gsn-root", it.depth === 0);
    const dot = q(".gsn-dot");
    if (st) dot.dataset.color = st.color;
    else if (st === undefined) dot.dataset.color = "PENDING";
    else delete dot.dataset.color;
    const c = q(".gsn-caret");
    if (it.expanded === null) {
      c.textContent = "";
      c.classList.remove("gsn-expanded");
      c.removeAttribute("title");
    } else {
      if (!c.firstChild) c.innerHTML = CHEVRON;
      c.classList.toggle("gsn-expanded", it.expanded); // same element -> the chevron rotates
      c.title = it.expanded ? "Thu gọn" : "Mở rộng";
    }
    q(".gsn-num").textContent = "#" + it.num;
    q(".gsn-text").textContent = shortTitle(it.title);
    q(".gsn-prog").textContent = it.progress;
    const av = q(".gsn-avatars");
    const avSig = namesOf(it);
    if (av.dataset.sig !== avSig) { // rebuild only when assignees change, so avatars don't reload
      av.dataset.sig = avSig;
      av.textContent = "";
      const list = it.assignees || [];
      for (const u of list.slice(0, 3)) {
        const img = document.createElement("img");
        img.src = u.src;
        img.alt = "";
        av.appendChild(img);
      }
      if (list.length > 3) av.insertAdjacentHTML("beforeend", `<span class="gsn-more">+${list.length - 3}</span>`);
    }
  }

  // Update the list in place (keyed by issue) so rows can slide in / out instead of being rebuilt.
  function reconcile(body, items, activeKey, pageKey, animate) {
    const old = new Map();
    for (const el of body.children) if (!el.classList.contains("gsn-leave")) old.set(el.dataset.key, el);
    let prev = null;
    for (const it of items) {
      let el = old.get(it.key);
      if (el) old.delete(it.key);
      else {
        el = createRow();
        if (animate) {
          el.classList.add("gsn-enter");
          setTimeout(() => el.classList.remove("gsn-enter"), 250);
        }
      }
      updateRow(el, it, activeKey, pageKey);
      let want = prev ? prev.nextSibling : body.firstChild;
      while (want && want.classList.contains("gsn-leave")) want = want.nextSibling; // leaving rows keep their spot
      if (el !== want) body.insertBefore(el, want);
      prev = el;
    }
    for (const el of old.values()) {
      if (!animate || el.classList.contains("gsn-placeholder")) { el.remove(); continue; }
      el.classList.add("gsn-leave");
      setTimeout(() => el.remove(), 200);
    }
  }

  // Scroll the panel (not the page) so the row of the issue being viewed is in sight.
  function scrollToRow(body, key) {
    const el = [...body.children].find((x) => x.dataset.key === key && !x.classList.contains("gsn-leave"));
    if (!el || !body.offsetHeight) return false; // not there yet, or the panel is folded
    const r = el.getBoundingClientRect(), b = body.getBoundingClientRect();
    if (r.top < b.top || r.bottom > b.bottom) body.scrollTop += r.top - b.top - (b.height - r.height) / 2;
    return true;
  }

  function render() {
    const cur = currentIssue();
    const panel = panelEl;
    if (!cur) { panel?.remove(); lastKey = ""; shownRoot = ""; return; }
    if (!ready) return;

    const pageKey = refKey(cur);
    const activeKey = cur.active ? refKey(cur.active) : pageKey;
    upsert(cur);
    watchNative(cur.active ? [cur, cur.active] : [cur]);
    // the issue just left (closed side panel, other page) may have been changed there: title, state, Status
    if (shownActive && shownActive !== activeKey) {
      refresh(shownActive);
      refresh(nodes.get(shownActive)?.parent);
    }
    shownActive = activeKey;

    const root = findRoot(pageKey);
    useTree(root);
    if (revealed !== activeKey && reveal(activeKey)) revealed = activeKey;
    const items = flatten(root);
    // only issues that belong to a tree of sub-issues get the panel
    if (items.length < 2) { panel?.classList.add("gsn-none"); lastKey = ""; return; }

    const p = ensurePanel();
    const locate = p.querySelector(".gsn-locate");
    const hasNative = !!findSubIssueSection(cur);
    if (locate.hidden === hasNative) locate.hidden = !hasNative;

    const key = [cur.mode, root, activeKey, pageKey, items.map(rowSig).join(",")].join("|");
    if (key === lastKey) return;
    lastKey = key;

    p.classList.remove("gsn-none");
    const body = p.querySelector(".gsn-body");
    const animate = shownRoot === root; // no animation when a different tree is shown
    if (!animate) { shownRoot = root; scrolledTo = ""; body.textContent = ""; }
    shownCur = cur;
    shown = new Map(items.map((i) => [i.key, i]));
    const top = nodes.get(root);
    const title = p.querySelector(".gsn-title");
    title.textContent = `Sub-issues của #${top.num}`;
    title.title = top.title;
    // same as GitHub's "1 of 3": direct children only
    p.querySelector(".gsn-count").textContent = top.total ? `${top.done || 0}/${top.total} done` : "";
    reconcile(body, items, activeKey, pageKey, animate);
    applyFilter(p);
    if (scrolledTo !== activeKey) {
      // rows that just slid in have their full height once the animation is over
      const target = activeKey;
      setTimeout(() => { if (scrollToRow(body, target)) scrolledTo = target; }, animate ? 200 : 0);
    }
  }

  // ---------- observe SPA navigation + lazy-loaded page ----------
  // Throttle, not debounce: GitHub keeps mutating the page, a debounce kept postponing the update.
  let timer = null;
  function schedule() {
    if (!timer) timer = setTimeout(() => { timer = null; render(); }, 80);
  }
  // changes inside our own panel never need a re-scan
  new MutationObserver((recs) => {
    const p = panelEl;
    if (!p || recs.some((r) => !p.contains(r.target))) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });
  for (const ev of ["turbo:load", "turbo:render", "popstate", "hashchange"]) window.addEventListener(ev, schedule);
  const _ps = history.pushState, _rs = history.replaceState;
  history.pushState = function () { _ps.apply(this, arguments); schedule(); };
  history.replaceState = function () { _rs.apply(this, arguments); schedule(); };
  schedule();
})();
