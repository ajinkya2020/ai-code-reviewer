# AI Code Reviewer v2 – Quick Start

1. Load unpacked extension (chrome://extensions → Developer Mode → Load unpacked… → folder).
2. Open Options and paste your OpenAI API key. Pick a model.
3. Open a PR/MR on GitHub/GitLab. Click “Run Review” on the floating panel.
4. Suggestions appear grouped by file; inline badges added where possible.

Notes:
- Uses the page’s `.diff` endpoint when available for robust parsing; falls back to scraping.
- Enforces JSON output from the model and parses it; falls back to local heuristics if parsing fails.
- Never returns "No issues found" blindly; either returns comments or a specific reason with confidence.
- You can customize `rules.json` to match your team guidelines.
