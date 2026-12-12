import type { LegacyHost, Stage } from '../lib/notes-stack';

/**
 * Where each stage is served: the app's address and its Route 53 zone. Sign-in lives at
 * `auth.<domain>`. Every hostname of a stage comes from here.
 */
export type Hosts = {
  domain: string;
  zoneName: string;
  /** The construct id of `domain`'s DNS records (see NotesStackProps.records). */
  records?: string;
  /** Old addresses that now redirect to `domain` (see NotesStackProps.legacy). */
  legacy?: LegacyHost[];
};

export const HOSTS: Record<Stage, Hosts> = {
  dev: {
    domain: 'dev.assistant-mcp.com',
    zoneName: 'assistant-mcp.com',
    records: 'Home',
    legacy: [
      { domain: 'dev.ai-assisted.dev', zoneName: 'ai-assisted.dev', records: 'Site' },
      { domain: 'dev.notes.magj.dev', zoneName: 'magj.dev', records: 'App' },
    ],
  },
  prod: {
    domain: 'assistant-mcp.com',
    zoneName: 'assistant-mcp.com',
    records: 'Home',
    legacy: [
      { domain: 'ai-assisted.dev', zoneName: 'ai-assisted.dev', records: 'Site' },
      { domain: 'notes.magj.dev', zoneName: 'magj.dev', records: 'App' },
    ],
  },
};

/** The stack's address props for a stage. */
export const hostProps = (stage: Stage) => {
  const h = HOSTS[stage];
  return {
    domain: h.domain,
    authDomain: `auth.${h.domain}`,
    zoneName: h.zoneName,
    ...(h.records ? { records: h.records } : {}),
    ...(h.legacy ? { legacy: h.legacy } : {}),
  };
};
