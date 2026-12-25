# Paseo Agent Policies (`paseo-agent-policies`)

Composable behavioral policy & prompt injector for Paseo (`>=0.18.0`), supporting:

1. **Dual-delivery Policy Injection (Startup System Prompt + Zero-Overhead On-Demand Antigravity Hook)** — match rules by provider (`better-paseo-antigravity`, `claude`, `codex`, `*`, …), workspace path patterns (`afu-memory`, `*/video-*`, `!*/tmp/*`), and hierarchy (`root-only` / `subagents-only` / `all`), then deliver each rule either:
   - **`always` (Startup System Prompt)**: appended immediately during `agent.open.before`.
   - **`on-demand` (Antigravity Lifecycle Hook)**: `0` startup prompt bytes; automatically provisions and maintains `~/.gemini/config/plugins/paseo-agent-policies/` (`SessionStart` + `PreToolUse` + `PostToolUse` + `PreInvocation` + `Stop`), pre-renders the session's policy bundle (`PASEO_AGENT_POLICIES_SESSION_FILE`), and injects a matched rule at most once per conversation when the agent reads matching skill/files (`read_file` / `view_file*`) or user input matches prompt triggers (with word and slash-command boundary guards for ASCII tokens), while protecting built-in `invoke_subagent` child conversations from `root-only` rules. The companion hook also enforces a per-turn single-lane `PreToolUse` guardrail for Paseo-hosted Antigravity root sessions so a turn that calls Paseo `create_agent` (default `subscribe: true`) cannot mix in turn-locking native async tools (`invoke_subagent`, `run_workflow`, `swarm` `add`) and stall Paseo child callbacks.
2. **Server-side Paseo Profile pre-expansion (`{{profile:<slot>}}`) & Provider Readiness Guard** — bind any Paseo Profile in the UI; the server resolves `provider/model`, `modeId`, `thinkingOptionId`, `features`, and optional Profile `notes` (with cross-host profile-name fallback for `paseo-fleet-sync`) into a single `create_agent` JSON object template where `settings` is an object, and emits an upfront warning when the target provider or Pi sub-provider credential (`~/.pi/agent/auth.json` key presence) is unavailable on the host.
3. **Model-agnostic starter presets** — ships with 5 composable presets:
   - `delegate-long-monitors` (`{{profile:monitor}}`): non-interrupting monitor delegation for Antigravity (`agy acp`, including `better-paseo-antigravity-custom`) that preserves native concurrent `invoke_subagent` / `run_workflow` while delegating blocking polling to independent Paseo subagents (`subscribe: true` by default) using ETA-based initial waits, tiered polling with over-ETA backoff, and runtime-aware waiting (preferring native interruptible `clock.sleep` over shell loops), then ending the turn immediately.
   - `delegate-routine-chores` (`{{profile:chore}}`): read-only delegation for high-noise or batch mechanical chores (log analysis, full test-matrix triage, external research, cross-repo inventories) so the primary session stays focused on design and core implementation.
   - `delegate-independent-review` (`{{profile:reviewer}}`): low-noise cross-model read-only Code Review and root-cause diagnosis triggered only on explicit request, major milestone handoff, or repeated fix failures.
   - `pstack-paseo-routing` (`on-demand` hook preset, `{{profile:backend}}` / `{{profile:backend_high}}` / `{{profile:reviewer}}` / `{{profile:worker}}`): zero startup overhead until `poteto-mode`, `arena`, `interrogate`, or `thermos` is read or invoked, routing backend worktree tasks and cross-family adversarial/judge seats through Paseo profiles regardless of which primary model (such as Gemini 4 Neon or Carbon) runs the session.
   - `custom-behavior-policy`: general workspace and behavioral guardrails.
4. **Dual-mode Composer integration**:
   - **New / Draft session**: `Policies` composer control sets per-session overrides (`agent.metadata["paseo-agent-policies.overrides"]`) before Turn 1 opens (including forcing an `on-demand` policy ON from Turn 1 or muting it).
   - **Already-open session**: `Policies` composer control displays startup-injected and armed on-demand policies alongside turn attachments (and lets you attach/detach any rendered policy via the control, `+ → Agent policy`, or `/policies <policy-id>`).
5. **Conflict-free Multi-Host Sync + Local Overrides** — stores shared policies in `$PASEO_HOME/plugin-settings/paseo-agent-policies/` (automatically synced by `paseo-fleet-sync`), per-machine overrides (host-specific Profiles, switches, variables, workspace filters, hook auto-install opt-out) in `~/.config/paseo/agent-policies.local.json`, and ephemeral per-session on-demand bundles plus `.meta.json` session descriptors in `~/.cache/paseo-agent-policies/sessions/` so live policy edits refresh open sessions even across plugin reloads (`Session Composer Override > Local Host Override > Shared Baseline`).
6. **Cross-platform Policy Studio, Dependency Hints & Live Preview** — React Native UI compatible with Paseo Desktop, Web, iOS, and Android; automatically checks enabled policies' referenced Antigravity plugins and `~/.agents/skills/` entries on the current host and warns when local dependencies are missing (guiding you to sync them via Fleet Sync).

## Local Development & Verification

```bash
npm install
npm run check

# Install or reload in local Paseo daemon
paseo plugin install /home/hansong/projects/paseo-agent-policies --id paseo-agent-policies
paseo plugin reload paseo-agent-policies
paseo plugin ls paseo-agent-policies
paseo plugin logs paseo-agent-policies
```
