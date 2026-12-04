# Paseo Agent Policies (`paseo-agent-policies`)

Composable behavioral policy & prompt injector for Paseo (`>=0.19.1`), supporting:

1. **Silent conditional System Prompt injection (`agent.open.before`)** — match rules by provider (`better-paseo-antigravity`, `claude`, `codex`, `*`, …), workspace path patterns (`afu-memory`, `*/video-*`, `!*/tmp/*`), and hierarchy (`root-only` / `subagents-only` / `all`).
2. **Server-side Paseo Profile pre-expansion (`{{profile:<slot>}}`)** — bind any Paseo Profile in the UI; the server resolves `provider/model`, `modeId`, `thinkingOptionId`, and `features` (with cross-host profile-name fallback for `paseo-fleet-sync`) directly into `create_agent` instructions so the main agent needs zero `list_profiles` calls.
3. **Orthogonal non-interrupting monitor delegation for Antigravity (`agy acp`)** — ships with a built-in `delegate-long-monitors` starter policy that preserves `agy`'s native concurrent `invoke_subagent` / `run_workflow` for exploration, review, and coding while delegating blocking wait/polling loops (ODPS/Dataphin queries, GPU/Colab jobs, CI waits) to independent Paseo subagents (`notifyOnFinish: true`) so the main turn ends immediately (`idle`).
4. **Dual-mode Composer integration**:
   - **New / Draft session**: `Policies` composer control sets per-session overrides (`agent.metadata["paseo-agent-policies.overrides"]`) before Turn 1 opens.
   - **Already-open session**: `Policies` composer control, `+ → Agent policy` attachment source, and `/policies <policy-id>` attach any server-rendered policy directly to the current turn.
5. **Conflict-free Multi-Host Sync + Local Overrides** — stores shared policies in `$PASEO_HOME/plugin-settings/paseo-agent-policies/` (automatically synced by `paseo-fleet-sync`) and per-machine overrides (host-specific Profiles, switches, variables, workspace filters) in `~/.config/paseo/agent-policies.local.json` outside Fleet Sync (`Session Composer Override > Local Host Override > Shared Baseline`).
6. **Cross-platform Policy Studio & Live Preview** — React Native UI compatible with Paseo Desktop, Web, iOS, and Android.

## Local Development & Verification

```bash
npm install
npm run typecheck
npm test

# Client DOM-API safety audit (must output zero matches)
rg -n "document\.|window\.|localStorage|navigator\.|<[a-z]+[ >]|className=|onClick=" index.client.tsx client/

# Install or reload in local Paseo daemon
paseo plugin install /home/hansong/projects/paseo-agent-policies --id paseo-agent-policies
paseo plugin reload paseo-agent-policies
paseo plugin ls paseo-agent-policies
paseo plugin logs paseo-agent-policies
```
