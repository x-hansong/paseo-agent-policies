import crypto from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EMPTY_LOCAL_HOST_OVERRIDES,
  type LocalHostOverrides,
  type LocalPolicyRuleOverride,
  localHostOverridesSchema,
} from "../shared/settings.ts";

export function resolveLocalOverridesFilePath(customPath?: string): string {
  if (customPath?.trim()) {
    return path.resolve(customPath.trim());
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
  const configBase = xdgConfig ? path.resolve(xdgConfig) : path.join(os.homedir(), ".config");
  return path.join(configBase, "paseo", "agent-policies.local.json");
}

export function pruneLocalHostOverrides(input: LocalHostOverrides): LocalHostOverrides {
  const cleanedPolicies: Record<string, LocalPolicyRuleOverride> = {};

  for (const [policyId, rulePatch] of Object.entries(input.policies ?? {})) {
    const id = policyId.trim();
    if (!id) continue;

    const cleanedProfiles = Object.fromEntries(
      Object.entries(rulePatch.profiles ?? {}).filter(([slot]) => slot.trim().length > 0),
    );
    const cleanedVars = Object.fromEntries(
      Object.entries(rulePatch.vars ?? {}).filter(([key]) => key.trim().length > 0),
    );
    const cleanedWorkspacePatterns =
      rulePatch.workspacePatterns !== undefined
        ? rulePatch.workspacePatterns.map((p) => p.trim()).filter(Boolean)
        : undefined;

    const hasEnabled = rulePatch.enabled !== undefined;
    const hasProfiles = Object.keys(cleanedProfiles).length > 0;
    const hasVars = Object.keys(cleanedVars).length > 0;
    const hasWorkspaces = cleanedWorkspacePatterns !== undefined;

    if (hasEnabled || hasProfiles || hasVars || hasWorkspaces) {
      cleanedPolicies[id] = {
        ...(hasEnabled ? { enabled: rulePatch.enabled } : {}),
        profiles: cleanedProfiles,
        vars: cleanedVars,
        ...(hasWorkspaces ? { workspacePatterns: cleanedWorkspacePatterns } : {}),
      };
    }
  }

  return {
    version: 1,
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.agyHookAutoInstall !== undefined ? { agyHookAutoInstall: input.agyHookAutoInstall } : {}),
    policies: cleanedPolicies,
  };
}

export function hasAnyLocalOverrides(overrides: LocalHostOverrides): boolean {
  return overrides.enabled !== undefined ||
    overrides.agyHookAutoInstall !== undefined ||
    Object.keys(overrides.policies).length > 0;
}

export async function readLocalHostOverrides(customPath?: string): Promise<{
  hostname: string;
  filePath: string;
  overrides: LocalHostOverrides;
}> {
  const filePath = resolveLocalOverridesFilePath(customPath);
  const hostname = os.hostname() || "local-host";

  try {
    const rawText = await readFile(filePath, "utf8");
    const json = JSON.parse(rawText) as unknown;
    const parsed = localHostOverridesSchema.safeParse(json);
    if (parsed.success) {
      return {
        hostname,
        filePath,
        overrides: pruneLocalHostOverrides(parsed.data),
      };
    }
    console.error(
      "[paseo-agent-policies] invalid local overrides file, ignoring:",
      parsed.error.issues[0]?.message,
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      console.error(
        "[paseo-agent-policies] failed reading local overrides:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return {
    hostname,
    filePath,
    overrides: EMPTY_LOCAL_HOST_OVERRIDES,
  };
}

export async function writeLocalHostOverrides(
  nextOverrides: LocalHostOverrides,
  customPath?: string,
): Promise<{
  hostname: string;
  filePath: string;
  overrides: LocalHostOverrides;
}> {
  const filePath = resolveLocalOverridesFilePath(customPath);
  const hostname = os.hostname() || "local-host";
  const validated = pruneLocalHostOverrides(localHostOverridesSchema.parse(nextOverrides));

  if (!hasAnyLocalOverrides(validated)) {
    await rm(filePath, { force: true }).catch(() => {});
    return {
      hostname,
      filePath,
      overrides: EMPTY_LOCAL_HOST_OVERRIDES,
    };
  }

  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.agent-policies.local.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  const serialized = `${JSON.stringify(validated, null, 2)}\n`;
  await writeFile(tempPath, serialized, "utf8");
  await rename(tempPath, filePath);

  return {
    hostname,
    filePath,
    overrides: validated,
  };
}
