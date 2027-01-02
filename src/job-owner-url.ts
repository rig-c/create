import { isObject } from './check-context.ts';
import { ownerLanguageFinding } from './owner-language.ts';
import type { JsonObject } from './templates.ts';

export function jobOwnerUrl(ownerUrl: string, project: JsonObject): string {
  const owner = project.owner;
  if (!isObject(owner) || typeof owner.language !== 'string' || ownerLanguageFinding(project)) return ownerUrl;
  const language = owner.language.split('-')[0]?.toLowerCase();
  // Review rejects job-root language queries outside its English and Korean UI locales.
  if (language !== 'en' && language !== 'ko') return ownerUrl;
  const url = new URL(ownerUrl);
  url.searchParams.set('lang', language);
  return url.href;
}
