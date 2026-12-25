Agent Policies injects composable behavioral instructions and Profile-bound delegation rules into Paseo agent sessions without modifying saved agent configurations or interfering with built-in subagents.

## How it works

When an interactive agent session opens or reopens, the `agent.open.before` hook evaluates your ordered list of policy rules against the session's provider, workspace path, root-versus-subagent hierarchy, and per-session composer overrides. Each matching rule is delivered in one of two modes:

- **Startup System Prompt (`always`, default)**: Rendered into a `<paseo-agent-policies>` block and appended immediately to the session's system prompt.
- **On-Demand Antigravity Hook (`on-demand`)**: Adds zero bytes at session startup. The plugin automatically provisions and updates a self-contained companion hook plugin under `~/.gemini/config/plugins/paseo-agent-policies/` (`SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, and `Stop`), pre-renders the session's matching on-demand rules into a per-session bundle passed via `PASEO_AGENT_POLICIES_SESSION_FILE`, and injects each matched policy at most once per conversation when Antigravity reads a matching file path (`read_file` / `view_file`) or when user input matches configured prompt triggers (with word and slash-command boundary matching for plain ASCII tokens). Root-conversation claiming keeps `root-only` delegation rules out of built-in `invoke_subagent` child conversations, a per-turn `PreToolUse` guardrail prevents mixing subscribed Paseo `create_agent` calls with turn-locking native async tools (`invoke_subagent`, `run_workflow`, `swarm` `add`) in the same turn, and terminal `agy` runs outside Paseo exit in sub-millisecond no-op mode.

Templates support dynamic placeholders:

- `{{profile:<slot>}}` resolves a bound Paseo agent profile on the daemon host (matching by profile ID first and by profile name as a fallback across synced hosts), expands its `provider/model`, `modeId`, `thinkingOptionId`, `features`, and optional `notes` into a structured `create_agent` JSON object template, and warns upfront when the target provider or Pi sub-provider login is unavailable on the host.
- `{{var:<key>}}` substitutes configurable lists or constraints stored alongside the policy so you can adjust delegated tasks without rewriting the prompt body.
- `{{agent.provider}}`, `{{agent.cwd}}`, `{{agent.workspaceId}}`, and `{{agent.id}}` expose session context.

The plugin ships with five model-agnostic presets: `delegate-long-monitors` (`{{profile:monitor}}`, enabled by default for `better-paseo-antigravity`, `better-paseo-antigravity-custom`, and `antigravity` root sessions) hands off external blocking waits to independent Paseo subagents (`subscribe: true` by default) using ETA-based initial waits, tiered polling with over-ETA backoff, and runtime-aware waiting (preferring native interruptible `clock.sleep` over shell loops), then ends the turn immediately while leaving fast commands and built-in parallel subagents (`invoke_subagent`, `run_workflow`) untouched; `delegate-routine-chores` (`{{profile:chore}}`) offloads noisy, time-consuming read-only investigations, log triage, and cross-repo inventories; `delegate-independent-review` (`{{profile:reviewer}}`) provides low-noise, read-only cross-model code review and root-cause diagnosis; `pstack-paseo-routing` (`on-demand`, `{{profile:backend}}`, `{{profile:backend_high}}`, `{{profile:reviewer}}`, `{{profile:worker}}`) arms cross-model Paseo routing only when `poteto-mode`, `arena`, `interrogate`, or `thermos` is loaded or invoked; and `custom-behavior-policy` covers general workspace rules.

For sessions that are already open, the `Policies` composer control shows both startup-injected and armed on-demand policies alongside any turn-level attachments, and any policy can be attached to a single turn through the composer's `+` attachment menu, the `Policies` composer control, or `/policies <policy-id>`.

## Setup

Agent Policies requires Paseo 0.18.0 or later on the daemon and on each client app. It uses no external accounts, API keys, or third-party tools, and runs on macOS, Linux, and Windows.

Open **Settings → Plugins → Agent Policies** (or run **Manage Agent Policies** from the Command Center) to enable or edit rules, choose `Startup Prompt` or `On-Demand Hook` delivery, inspect or repair the host's Antigravity hook status, bind Paseo profiles to `{{profile:<slot>}}` slots, customize `{{var:<key>}}` variables, and preview both startup and on-demand rendered blocks against any provider and workspace directory.

## Capabilities, data, and limits

- **Settings and runtime storage**:
  - **Shared baseline**: Stored through Paseo's plugin settings store (`$PASEO_HOME/plugin-settings/paseo-agent-policies/`), so tools such as Fleet Sync synchronize your policy library across machines automatically.
  - **Local host overrides**: Stored outside the synced plugin-settings folder in `~/.config/paseo/agent-policies.local.json` (respecting `XDG_CONFIG_HOME`), including host-specific switches, profile/variable/workspace overrides, and optional Antigravity hook auto-install opt-out. Effective precedence is `Session Composer Override > Local Host Override > Shared Baseline`.
  - **On-demand hook & ephemeral bundles**: Companion Antigravity hook files live in `~/.gemini/config/plugins/paseo-agent-policies/` (never modifying shared `~/.gemini/config/hooks.json`), and pre-rendered per-session bundles alongside `.meta.json` session descriptors live in `~/.cache/paseo-agent-policies/sessions/` (respecting `XDG_CACHE_HOME`), refreshed live across plugin reloads when settings change and cleaned up when agents are archived or expire after 14 days.
- **Data read**: Reads configured Paseo agent profiles (`paseo.config.get()`), provider availability (`paseo.providers.snapshot()`), active agent metadata (`paseo.agents.list()` for legacy bundle upgrades), top-level provider keys in `~/.pi/agent/auth.json` (key presence only, never reading credential values), and directory existence under `~/.gemini/config/plugins/` and `~/.agents/skills/` for Policy Studio dependency warnings on the daemon host. Makes no external network requests.
- **Session metadata**: Per-session draft overrides created from the composer control are stored in `agent.metadata["paseo-agent-policies.overrides"]`.
- **Limits**: Startup `always` injection runs when a session opens or reopens (`agent.open.before`). `on-demand` hook delivery applies to Antigravity providers (`antigravity`, `better-paseo-antigravity`, `better-paseo-antigravity-custom`); on other providers, force a policy on in the draft composer or attach it to a turn via `+ → Agent policy` or `/policies <id>`. Up to 64 policy rules are supported per host.
