import { optionFile, selection } from './choices.ts';
import { asArray, isObject, type Item } from './check-context.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

function delegatedAsks(dir: string, item: Item): string[] {
  const answer = item.state.state === 'user' || item.state.state === 'delegated' ? item.state.answer : null;
  if (answer) {
    const fromAsks = asArray(answer.asks)
      .filter((a): a is JsonObject => isObject(a) && a.state === 'delegated' && typeof a.id === 'string')
      .map(a => String(a.id));
    if (fromAsks.length > 0) return fromAsks;
    if (isObject(answer.agent_decision) && typeof answer.agent_decision.covers === 'string') {
      const covers = answer.agent_decision.covers.split(',').map(s => s.trim()).filter(Boolean);
      if (covers.length > 0) return covers;
    }
    if (isObject(answer.choice) && isObject(answer.choice.set)) {
      try {
        const { set } = optionFile(dir, answer.choice.set);
        const selected = selection(set, answer.choice);
        if (selected.autos.length > 0) return selected.autos;
      } catch { /* Fall back to question id. */ }
    }
  }
  return [item.id];
}

export function decisionCommand(dir: string, item: Item): string {
  const fragments = delegatedAsks(dir, item)
    .map(ask => ` --fragment ${shellWord(`${ask}=<json>`)}`)
    .join('');
  return `rig-create interview-decision ${shellWord(item.id)} ${shellWord(dir)} --by agent --reasoning-file '<file>'${fragments}`;
}
