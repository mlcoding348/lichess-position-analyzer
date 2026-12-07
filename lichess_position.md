# MASTER PROJECT RECORD — Lichess Position Analyzer

## Project Identity
- **Project Name:** Lichess Position Analyzer
- **Purpose:** Manifest V3 Chrome extension providing board state extraction, FEN validation, and local Stockfish WASM analysis across Lichess views via a Shadow DOM floating sidebar and popup.
- **Current Status:** Refactoring specification prepared; awaiting implementation in target workspace.
- **Intended Destination:** Google AI Studio
- **Current Operating Mode:** STANDARD (transitioning to implementation)

## Objectives
- **Primary Objective:** Replace implicit/inverted engine-gating checks with explicit per-mode boolean flags (defaulting to `false` in code) and a single computed `engineAllowed` boolean enforced in both `content.js` and `background.js`.
- **Definition of Success:** Every Lichess mode maps to an explicit boolean in code (default `false`); `engineAllowed` is computed deterministically from mode allowance and global/board state; `background.js` blocks `OFFSCREEN_ANALYZE` and sends `OFFSCREEN_STOP` whenever `engineAllowed === false`; UI accurately reflects disabled/locked states without stale engine data.

## Confirmed Requirements
- **Per-Mode Explicit Booleans (`P0`):** Individual boolean flags per mode defined in code (`DEFAULT_SETTINGS` / master config), defaulting to `false` so analysis is disabled unless explicitly enabled in code.
- **Single Computed `engineAllowed` Boolean (`P0`):** Derived from the active mode's boolean flag plus board validity/non-terminal state and `!enginePaused`.
- **UI & Engine Behavior on Disallowed Mode (`P1`):** Keep board/FEN/status visible while stopping Stockfish and hiding/locking candidate lines and evaluation when `engineAllowed === false`.
- **Centralized Enforcement (`P0`):** `background.js` enforces `engineAllowed` before starting or restarting Stockfish analysis.

## Decisions & Assumptions
- **Confirmed:** Per-mode booleans default to `false` in code; `engineAllowed` is a single computed boolean; `background.js` enforces it; destination is Google AI Studio.
- **Assumption (`UNVERIFIED` until implemented):** Source files are provided inline rather than via a live filesystem tool, so refactored files will be generated from the master prompt in Google AI Studio.

## Architecture & Key Files
- `manifest.json` — MV3 configuration, permissions, content scripts, and offscreen/WASM resources.
- `background.js` — Service worker managing settings, tab states, badge updates, and `OFFSCREEN_ANALYZE` / `OFFSCREEN_STOP` / `OFFSCREEN_RESTART` lifecycle.
- `content.js` & `content.css` — Chessground DOM parser, `chess.js` FEN builder, mode/boolean evaluator, and Shadow DOM floating sidebar.
- `engine.js`, `offscreen.html`, `offscreen.js` — Offscreen document hosting the local Stockfish WASM UCI worker.
- `popup.html`, `popup.js`, `styles.css` — Extension action popup UI and state synchronization.

## Open Questions & Risks
- **Risk:** Keeping `content.js` (classic script) and `background.js` / `offscreen.js` (ES modules) in sync on mode definitions and boolean names—mitigate via a single shared policy definition.
- **Open Question:** Whether any future UI toggle should override a `false` code-level mode flag (currently disallowed by requirement: code/master config controls per-mode flags).

## Change History
- **2026-12-06:** Initial discovery and requirements alignment for explicit per-mode boolean flags and computed `engineAllowed` gate.