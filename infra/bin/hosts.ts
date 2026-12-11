import type { Stage } from '../lib/notes-stack';

/**
 * Where each stage is served: the app's address and its Route 53 zone. Sign-in lives at
 * `auth.<domain>`. Every hostname of a stage comes from here.
 */
export type Hosts = {
  domain: string;
  zoneName: string;
  /** An old address that now redirects to `domain` (see NotesStackProps.legacy). */
  legacy?: { domain: string; zoneName: string };
};

export const HOSTS: Record<Stage, Hosts> = {
  dev: {
    domain: 'dev.ai-assisted.dev',
    zoneName: 'ai-assisted.dev',
    legacy: { domain: 'dev.notes.magj.dev', zoneName: 'magj.dev' },
  },
  prod: {
    domain: 'ai-assisted.dev',
    zoneName: 'ai-assisted.dev',
    legacy: { domain: 'notes.magj.dev', zoneName: 'magj.dev' },
  },
};

/** The stack's address props for a stage. */
export const hostProps = (stage: Stage) => {
  const h = HOSTS[stage];
  return {
    domain: h.domain,
    authDomain: `auth.${h.domain}`,
    zoneName: h.zoneName,
    ...(h.legacy ? { legacy: h.legacy } : {}),
  };
};
