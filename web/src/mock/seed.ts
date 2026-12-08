import type { Role, VaultSettings } from '@notes/core';

export type SeedVault = {
  id: string;
  name: string;
  role: Role;
  folders?: string[];
  notes: [path: string, body: string][];
  /** M9 extras. */
  settings?: Partial<VaultSettings>;
  pins?: string[];
  trashed?: [path: string, body: string, deletedBy: string, daysAgo: number][];
  /** Notes published at /p/<token> from the start (try /p/demo-notes-app). */
  published?: [path: string, token: string][];
};

export const seed: SeedVault[] = [
  {
    id: 'personal',
    name: 'Personal',
    role: 'owner',
    folders: ['Journal', 'Projects', 'Projects/Notes app', 'Reading', 'Templates'],
    settings: { dailyTemplate: 'Templates/Daily.md' },
    pins: ['Projects/Notes app.md'],
    published: [['Projects/Notes app.md', 'demo-notes-app']],
    trashed: [
      ['Old ideas.md', 'Things I no longer need.\n\n- [ ] Learn the banjo', 'u-ana', 3],
      ['Projects/Draft plan.md', 'A first draft, replaced by [[Notes app]].', 'u-dev', 27],
    ],
    notes: [
      [
        'Start here.md',
        `This vault runs on the **mock API**: everything lives in memory and resets on reload.

Links between notes use double brackets, like [[Notes app]] or [[Reading/Reading list|my reading list]].
A link to a note that doesn't exist yet looks dimmed: [[Someday maybe]]. Click it to create it.

## Try these
- [ ] Press Ctrl-K (or ⌘K) and type a few letters of a note title
- [ ] Type \`[[\` to link another note
- [x] Open the history from the note menu
- Use the *outline* on the right to jump between headings

#welcome`,
      ],
      [
        'Projects/Notes app.md',
        `A small Obsidian-like app at notes.magj.dev, cloud-only, with a web PWA and a Flutter client.

## Milestones
1. Auth and vaults
2. Notes API
3. Web workspace, the one you are looking at
4. Links, backlinks and search

## Open questions
- How should [[Conflict policy]] work when two devices save the same note?
- Do we need _per-folder_ sharing, or are vaults enough?

See also [[Start here]] and the [design doc](https://notes.magj.dev).

#project #web`,
      ],
      [
        'Projects/Notes app/Conflict policy.md',
        `When a save comes back with **409**, the editor shows both versions side by side.

> The later save loses: it gets a conflict prompt instead of overwriting.

Options are listed in \`web/src/conflict.ts\`. Back to [[Notes app]].

#project #decision`,
      ],
      [
        'Journal/2026-12-07.md',
        `Worked on the workspace layout. The sidebar collapses into a drawer on the phone.

- [x] Tree and tags
- [ ] Version history drawer
- [ ] Quick switcher

#journal`,
      ],
      [
        'Templates/Daily.md',
        `# {{date:dddd, D MMMM YYYY}}

## Plan
- [ ] 

## Notes

#journal`,
      ],
      [
        'Templates/Meeting.md',
        `# {{title}}

{{date}} {{time}}

## Attendees
- 

## Actions
- [ ] `,
      ],
      [
        'Reading/Reading list.md',
        `## Now
- *The Elements of Typographic Style*, Robert Bringhurst
- *How to Take Smart Notes*, Sönke Ahrens

## Later
- *A Pattern Language*

Notes on the first one go in [[Typography]].

#reading`,
      ],
    ],
  },
  {
    id: 'team',
    name: 'Team handbook',
    role: 'editor',
    notes: [
      ['Onboarding.md', 'Welcome aboard. Read [[Release process]] first.\n\n#handbook'],
      [
        'Release process.md',
        '1. Merge to `main`\n2. Tag the release\n3. Watch the dashboards\n\n#handbook',
      ],
    ],
  },
  {
    id: 'shared',
    name: 'Shared with me',
    role: 'viewer',
    notes: [['Recipes.md', 'Read-only for you: you are a **viewer** here.\n']],
  },
  { id: 'empty', name: 'Empty vault', role: 'owner', notes: [] },
];
