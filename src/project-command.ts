import { accessSync, constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { realpathSync, statSync, withExternalCheckRead } from './check-reads.ts';
import { collectionDirOf } from './collection-binding-reader.ts';
import { shellWord } from './shell-word.ts';

function hasLocalBin(dir: string, tool: string): boolean {
  try {
    const bin = join(dir, 'node_modules', '.bin', tool);
    withExternalCheckRead(() => accessSync(bin, constants.X_OK));
    return statSync(bin).isFile();
  } catch { return false; }
}

// The emitted shell commands use shellWord for literal arguments and join
// invocations with subshells and shell operators. Keep all other syntax intact.
const SHELL_TOKEN = /(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\()&|;<>])+|&&|\|\||[();|&<>]/g;
const SHELL_SEPARATOR = /^(?:&&|\|\||[();|&])$/;

function renderLocalTools(command: string, tools: ReadonlySet<string>): string {
  let commandStart = true;
  return command.replace(SHELL_TOKEN, token => {
    if (SHELL_SEPARATOR.test(token)) {
      commandStart = true;
      return token;
    }
    const localTool = commandStart && tools.has(token);
    commandStart = false;
    return localTool ? `bun x --no-install ${token}` : token;
  });
}

export function projectCommandRenderer(dir: string): (command: string) => string {
  const physicalRoot = realpathSync(dir);
  const memberParent = dirname(physicalRoot);
  const collection = basename(memberParent) === 'members' ? collectionDirOf(dirname(memberParent)) : null;
  const tools = new Set(['rig-create', 'rig-parts', 'rigc'].filter(tool =>
    hasLocalBin(physicalRoot, tool) || (collection !== null && hasLocalBin(collection, tool))));
  return command => {
    const rendered = renderLocalTools(command, tools);
    if (rendered === command) return command;
    const scope = `(cd ${shellWord(physicalRoot)} && `;
    return rendered.startsWith(scope) ? rendered : `${scope}${rendered})`;
  };
}
