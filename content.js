(function () {
  const state = { panel: null };

  function platform() {
    const h = location.host;
    if (h.includes("github.com")) return "github";
    if (h.includes("gitlab.com")) return "gitlab";
    return "unknown";
  }

  function isPRPage() {
    const p = platform();
    if (p === "github") return /\/pull\//.test(location.pathname);
    if (p === "gitlab") return /\/merge_requests\//.test(location.pathname);
    return false;
  }

  function getRepo() {
    const parts = location.pathname.split("/").filter(Boolean);
    if (platform() === "github" && parts.length >= 4 && parts[2] === "pull") {
      return `${parts[0]}/${parts[1]}`;
    }
    if (platform() === "gitlab" && parts.length >= 4 && parts[2] === "-/merge_requests") {
      return `${parts[0]}/${parts[1]}`;
    }
    return "";
  }

  async function fetchUnifiedDiff() {
    const url = new URL(location.href);
    let diffUrl = url.href;
    if (!diffUrl.endsWith(".diff")) diffUrl += ".diff";
    try {
      const res = await fetch(diffUrl, { credentials: "include" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const txt = await res.text();
      if (txt && txt.includes("diff --git")) return txt;
    } catch (_) {}
    return null;
  }

  // Fallback: scrape visible added lines (best-effort)
  function scrapeDiffFallback() {
    const p = platform();
    const files = [];
    if (p === "github") {
      document.querySelectorAll(".file").forEach((file) => {
        const path = file.querySelector(".file-header [data-path]")?.getAttribute("data-path")
          || file.querySelector(".file-info a")?.getAttribute("title")
          || file.querySelector(".file-info a")?.textContent?.trim()
          || "unknown";
        const added = Array.from(file.querySelectorAll(".blob-code-addition")).map(el => "+ " + el.innerText);
        const removed = Array.from(file.querySelectorAll(".blob-code-deletion")).map(el => "- " + el.innerText);
        if (added.length || removed.length) {
          files.push(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n` + added.concat(removed).join("\n"));
        }
      });
    } else if (p === "gitlab") {
      document.querySelectorAll(".file-holder").forEach((file) => {
        const path = file.getAttribute("data-filename") || file.querySelector(".file-title-name")?.textContent?.trim() || "unknown";
        const added = Array.from(file.querySelectorAll(".line_holder.new .line_content")).map(el => "+ " + el.textContent);
        const removed = Array.from(file.querySelectorAll(".line_holder.old .line_content")).map(el => "- " + el.textContent);
        if (added.length || removed.length) {
          files.push(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n` + added.concat(removed).join("\n"));
        }
      });
    }
    return files.join("\n\n");
  }

  function chunk(text, size = 9000) { // ~9k chars per chunk
    const chunks = [];
    for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
    return chunks;
  }

  function ensurePanel() {
    if (state.panel) return state.panel;
    const panel = document.createElement("div");
    panel.id = "ai-review-panel";
    panel.innerHTML = `
      <div class="air-header">🤖 AI Code Reviewer v2
        <button id="air-run">Run Review</button>
      </div>
      <div class="air-body"><em>Ready.</em></div>
    `;
    document.body.appendChild(panel);
    state.panel = panel;
    panel.querySelector('#air-run').addEventListener('click', runReview);
    return panel;
  }

  function renderResults({ comments, summary, confidence }) {
    const body = state.panel.querySelector('.air-body');
    if (!comments?.length) {
      body.innerHTML = `<div class="air-empty">No comments returned. (Summary: ${summary || 'n/a'})</div>`;
      return;
    }
    const groups = {};
    for (const c of comments) {
      const key = c.file || '—';
      if (!groups[key]) groups[key] = [];
      groups[key].push(c);
    }

    const html = [`<div class="air-summary">${summary || ''} <span class="air-conf">(conf: ${confidence.toFixed(2)})</span></div>`];
    for (const [file, list] of Object.entries(groups)) {
      html.push(`<div class="air-file"><div class="air-file-name">${file}</div>`);
      list.forEach(item => {
        const sev = item.severity || 'suggestion';
        const ln = Number.isFinite(item.line) ? `L${item.line}` : '';
        html.push(`
          <div class="air-comment air-${sev}">
            <div class="air-row"><span class="air-badge air-${sev}">${sev}</span><span class="air-ln">${ln}</span> <strong>${item.title || ''}</strong></div>
            <div class="air-bodytext">${escapeHTML(item.body || '')}</div>
            ${item.suggested_patch ? `<pre class="air-patch">${escapeHTML(item.suggested_patch)}</pre>` : ''}
          </div>
        `);
        // Try to annotate line in-page for GitHub/GitLab (best-effort)
        tryAnnotateInline(file, item.line, `${sev.toUpperCase()}: ${item.title || ''}`);
      });
      html.push(`</div>`);
    }
    body.innerHTML = html.join('');
  }

  function escapeHTML(s) {
    return (s || '').replace(/[&<>]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  }

  function tryAnnotateInline(filePath, line, text) {
    if (!filePath || !line) return;
    const p = platform();
    try {
      if (p === 'github') {
        // Find file container by data-path
        const file = Array.from(document.querySelectorAll('.file'))
          .find(f => f.querySelector('[data-path]')?.getAttribute('data-path') === filePath);
        if (!file) return;
        // Find new-file line cell with matching line number
        const lnCell = file.querySelector(`.blob-num-addition[data-line-number="${line}"]`)
          || file.querySelector(`.js-linkable-line-number[data-line-number="${line}"]`);
        if (!lnCell) return;
        const row = lnCell.closest('tr');
        const mark = document.createElement('span');
        mark.className = 'air-inline';
        mark.textContent = ` ${text}`;
        row?.querySelector('.blob-code')?.appendChild(mark);
      } else if (p === 'gitlab') {
        const file = Array.from(document.querySelectorAll('.file-holder'))
          .find(f => (f.getAttribute('data-filename') || '').trim() === filePath);
        if (!file) return;
        const selector = `.line_holder.new [data-linenumber="${line}"]`;
        const lnCell = file.querySelector(selector);
        if (!lnCell) return;
        const row = lnCell.closest('tr');
        const mark = document.createElement('span');
        mark.className = 'air-inline';
        mark.textContent = ` ${text}`;
        row?.querySelector('.line_content')?.appendChild(mark);
      }
    } catch (_) {}
  }

  async function runReview() {
    const panel = ensurePanel();
    const body = panel.querySelector('.air-body');
    body.textContent = 'Collecting diff…';

    let diffText = await fetchUnifiedDiff();
    if (!diffText) {
      diffText = scrapeDiffFallback();
    }

    if (!diffText) {
      body.textContent = 'Could not get diff. Is this a PR/MR page?';
      return;
    }

    const diffChunks = chunk(diffText);
    body.textContent = `Reviewing ${diffChunks.length} chunk(s)…`;

    chrome.runtime.sendMessage({
      type: 'RUN_REVIEW',
      diffChunks,
      platform: platform(),
      repo: getRepo()
    }, (resp) => {
      if (!resp?.ok) {
        body.textContent = `Error: ${resp?.error || 'Unknown error'}`;
        return;
      }
      renderResults(resp.data);
    });
  }

  function injectUI() {
    if (!isPRPage()) return;
    ensurePanel();
  }

  // Init after DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectUI);
  } else {
    injectUI();
  }
})();