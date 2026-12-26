# Practice answer reader upgrade

Scope: permitted mock interviews, study and consent-based conversations. The existing window behavior, providers/model selection, credentials, security settings, database and global shortcuts were not changed. This is a separate review candidate, not an automatic installation.

## Changes
- A completed, nonempty answer matching the current question and session now exposes an explicit Answer Ready button. Partial transcription and generating states do not count as ready.
- Enter with GigaAgent focused opens a dedicated in-window reader; 9 or Back restores the mounted workspace. Editing fields, dialogs, modifiers and repeated/composing key events are excluded. If the existing window does not accept keyboard focus, the visible button works without changing window settings.
- Reader preserves answer identity and scroll, renders code with basic syntax highlighting, and supports copying, saving and history navigation. History and saved answers can be opened without another generation.
- The question-review UI distinguishes partial, recognized and manually edited questions. Request deduplication and stale-event checks reduce accidental repeat answers and cross-session responses.
- History and generated-answer search, bounded conversation context, and clearer answer prompts. Arithmetic hints no longer assert that the final answer was mathematically verified.

## Verification and limits
- `npm run typecheck`, `npm test` (197 tests), and `npm run build` are the regression/build gates.
- Real Windows interaction, real microphone and Gemini response timing have not been end-to-end verified. No latency guarantee is asserted. The existing provider selection and transcription engine are retained. Full TeX rendering and every advanced response-mode idea from the broader brief are not implemented in this increment.
- Review the diff before merging. Preserve the original installation and user data until the candidate is accepted.
