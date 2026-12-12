# Hosted Coding-Agent Trace Note

- **Environment**: Google AI Studio Build hosted container (`/app/applet`)
- **Tool**: Google AI Studio Build coding agent
- **Date**: 2026-12-12

## Trace Availability & Redactions

Internal IDE/CLI trajectory JSONL logs (`~/.gemini/antigravity/brain/.../transcript.jsonl`, `~/.claude/projects/`, `~/.codex/sessions/`) do not exist inside this isolated container filesystem and are not exported by the hosted runtime. Per `agent_trace_instructions.md` ("Other tools and hosted chats"), no artificial IDE trajectory log was fabricated.

Instead:
- The complete chronological record of user prompts, agent responses, tool actions, corrections, and environment limitations is preserved in `/log.txt`.
- Per-case agent reasoning traces across all 500 scored requests (`case_id`, `campaign_id`, `as_of`, evaluator verdict, score, and step-by-step tool calls) are preserved in `code/evaluation/traces/scored_traces.jsonl` (included inside `code.zip`).
- Secrets/credentials check: `GEMINI_API_KEY` was not configured in the container environment (`0` external LLM calls executed; no API keys or credentials exist in staged files).
