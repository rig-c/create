import { lstatSync } from 'node:fs';
import { join } from 'node:path';

interface MemberLocation {
  name: string;
  registeredPath: string | null;
}

export function registeredCurrentPath(member: MemberLocation): string | undefined {
  const name = member.name;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return undefined;
  const expected = `members/${name}/project.json`;
  return member.registeredPath === expected ? expected : undefined;
}

/** Follow only ordinary directories in the collection work tree when reading a live member. */
export function liveCurrentMemberProblem(dir: string, member: MemberLocation): string | undefined {
  const path = registeredCurrentPath(member);
  if (path === undefined) return 'the registration must name the literal members/<name>/project.json path';
  try {
    let parent = dir;
    const components = path.split('/');
    for (const [index, component] of components.entries()) {
      const file = join(parent, component);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat === undefined) return undefined; // The normal missing-record check handles this.
      if (index === components.length - 1 ? !stat.isFile() : !stat.isDirectory()) return `${path} uses a link or non-regular entry`;
      if (index < components.length - 1 && lstatSync(join(file, '.git'), { throwIfNoEntry: false })) return `${path} is inside a nested repository`;
      parent = file;
    }
  } catch {
    return `${path} cannot be inspected inside the collection work tree`;
  }
}
