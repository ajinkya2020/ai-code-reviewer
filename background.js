const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions"; // works with key from options

// Fetch user config (apiKey, model, minSeverity)
async function getConfig() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(
      { apiKey: "", model: "gpt-4o-mini", minSeverity: "suggestion" },
      resolve
    );
  });
}

// Robust JSON parse: extract first JSON object if wrapped in prose
function safeParseJSON(text) {
  try { return JSON.parse(text); } catch (_) {}
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch (_) {}
  }
  return null;
}

function buildMessages({ diffChunk, rules, repo, platform }) {
  const system = {
    role: "system",
    content: [
      "You are a meticulous senior code reviewer.",
      "Output ONLY valid JSON.",
      "Reference new-file line numbers when possible.",
      "Be specific, actionable, and concise."
    ].join(" ")
  };

  const user = {
    role: "user",
    content: `Project rules: ${rules.join("; ")}
Platform: ${platform}\nRepo: ${repo}
Unified diff chunk (may include multiple files):\n\n${diffChunk}\n\nReturn JSON with this shape:\n{\n  "comments": [\n    {\n      "file": "path/to/file",\n      "line": 123, // new-file line number if applicable, else null\n      "severity": "nit|suggestion|issue|bug|security",\n      "title": "Short summary",\n      "body": "One or two actionable sentences.",\n      "suggested_patch": "optional code or diff snippet"\n    }\n  ],\n  "summary": "Overall assessment in one sentence.",\n  "no_comments_reason": "Present ONLY if comments is empty.",\n  "confidence": 0.0 // 0-1
}\n
Rules:\n- Prefer at least 3 comments per file chunk unless code is stellar.\n- If no issues, still add one positive note referencing something specific.\n- Never return empty JSON or prose.`
  };

  return [system, user];
}

async function callLLM({ apiKey, model, diffChunk, rules, repo, platform }) {
  const messages = buildMessages({ diffChunk, rules, repo, platform });
  const res = await fetch(OPENAI_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages
    })
  });
  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`LLM HTTP ${res.status}: ${errorText}`);
  }
  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content || "";
  const parsed = safeParseJSON(raw);
  if (!parsed) {
    console.error("Raw model output:", raw);
    throw new Error("Failed to parse JSON from model");
  }
  return parsed;
}


// Lightweight local heuristics to avoid empty results when model is cautious
function localHeuristics(diffChunk) {
  const comments = [];
  // Example heuristics
  if (/startsWith\(\s*['\"]/.test(diffChunk) && /importPath/.test(diffChunk)) {
    comments.push({
      file: null,
      line: null,
      severity: "suggestion",
      title: "Sanitize importPath before quoting",
      body: "If importPath can contain quotes, escape or use JSON.stringify to avoid malformed params.",
      suggested_patch: null
    });
  }
  if (/raws\s*:\s*\{\s*semicolon:\s*true/.test(diffChunk)) {
    comments.push({
      file: null,
      line: null,
      severity: "nit",
      title: "Preserve existing formatting",
      body: "Consider deriving whitespace/semicolon from surrounding nodes instead of forcing a newline.",
      suggested_patch: null
    });
  }
  return comments;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "RUN_REVIEW") {
    (async () => {
      try {
        console.log("[BG] Received message:", msg); // 🔥 Debug log
        const { apiKey, model } = await getConfig();
        if (!apiKey) throw new Error("Missing API key. Set it in extension options.");

        const rulesUrl = chrome.runtime.getURL("rules.json");
        const rules = (await fetch(rulesUrl).then(r => r.json())).rules || [];

        const platform = msg.platform || "unknown";
        const repo = msg.repo || "";

        const results = [];
        for (const chunk of msg.diffChunks || []) {
          let parsed;
          try {
            parsed = await callLLM({ apiKey, model, diffChunk: chunk, rules, repo, platform });
          } catch (e) {
            console.error("[BG] LLM call failed:", e);
            parsed = { comments: localHeuristics(chunk), summary: "Heuristic fallback", confidence: 0.3 };
          }
          results.push(parsed);
        }

        const merged = { comments: [], summary: [], confidence: [] };
        for (const r of results) {
          if (r.comments?.length) merged.comments.push(...r.comments);
          if (r.summary) merged.summary.push(r.summary);
          if (typeof r.confidence === "number") merged.confidence.push(r.confidence);
        }
        const confidenceAvg = merged.confidence.length
          ? merged.confidence.reduce((a, b) => a + b, 0) / merged.confidence.length
          : 0.5;

        console.log("[BG] Sending response:", merged);
        sendResponse({
          ok: true,
          data: {
            comments: merged.comments,
            summary: merged.summary.join(" | "),
            confidence: confidenceAvg
          }
        });
      } catch (err) {
        console.error("[BG] Error:", err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }
});
