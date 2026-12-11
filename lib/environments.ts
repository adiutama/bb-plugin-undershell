// bb's environments as Services names them (SVC-14): bb's name, else its
// branch, else its folder, told apart from same-named ones of the project.

export interface EnvironmentRecord {
  id: string;
  name: string | null;
  branchName?: string | null;
  path: string | null;
  hostId: string;
  status: string;
}

export interface EnvironmentInfo {
  id: string;
  /** SVC-14: the name as Services shows it, told apart from same-named ones. */
  name: string;
  path: string;
  hostId: string;
}

export function environmentName(env: EnvironmentRecord): string {
  if (env.name) return env.name;
  if (env.branchName) return env.branchName;
  return env.path?.split("/").filter(Boolean).pop() ?? env.id;
}

function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/**
 * SVC-14: the last segment of `path` that differs from the segment at the
 * same distance from the end in every other path; null when none does.
 */
export function distinguishingSegment(path: string, others: readonly string[]): string | null {
  const own = segments(path);
  const rest = others.map(segments);
  for (let back = 1; back <= own.length; back++) {
    const segment = own[own.length - back];
    if (rest.every((other) => other[other.length - back] !== segment)) return segment ?? null;
  }
  return null;
}

/**
 * SVC-14: each environment's name as Services shows it. Names shared within
 * the project are followed by " · " and the part of the path that tells them
 * apart.
 */
export function environmentInfos(environments: readonly EnvironmentRecord[]): EnvironmentInfo[] {
  const base = environments.map(environmentName);
  return environments.map((env, index) => {
    const name = base[index] ?? env.id;
    const path = env.path ?? "";
    const others = environments
      .filter((_, i) => i !== index && base[i] === name)
      .map((other) => other.path ?? "");
    const suffix = others.length > 0 ? distinguishingSegment(path, others) : null;
    return {
      id: env.id,
      name: suffix ? `${name} · ${suffix}` : name,
      path,
      hostId: env.hostId,
    };
  });
}
