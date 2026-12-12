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
  /** M11b: ready attachments, [folder, name, contentType, base64 bytes]. */
  files?: [folder: string, name: string, contentType: string, base64: string][];
  /** Notes published at /p/<token> from the start (try /p/demo-notes-app). */
  published?: [path: string, token: string][];
};

/** A 120x60 PNG of four stripes, for the seeded attachment. */
const STRIPES_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAHgAAAA8CAIAAAAiz+n/AAAAiUlEQVR42u3QQQ3AIBAAMJxgZTpI0IGJiUAEWvbcAwVIwMXlHk2qoKX2QYCiQLRoRIsWbUG0aESLFm1BtGhEZ41+3kkA0aJFI1q0aAWiRSNatGgLokUjOm30t38CiBYtGtGiRSsQLRrRokVbEC0a0Wmjz2oEEC1aNKJFi1YgWjSiRYu2IFo0orO6C+zfaalqK8wAAAAASUVORK5CYII=';

export const seed: SeedVault[] = [
  {
    id: 'personal',
    name: 'Personal',
    role: 'owner',
    folders: [
      'Journal',
      'Projects',
      'Projects/Notes app',
      'Prompts',
      'Prompts/Writing',
      'Reading',
      'Skills',
      'Skills/meeting-notes',
      'Templates',
    ],
    settings: { dailyTemplate: 'Templates/Daily.md' },
    pins: ['Projects/Notes app.md'],
    published: [['Projects/Notes app.md', 'demo-notes-app']],
    files: [
      ['Projects/Notes app', 'diagram.png', 'image/png', STRIPES_PNG],
      [
        'Files',
        'readme.txt',
        'text/plain',
        btoa('An attachment in Files/, where uploads from a note at the top level go.\n'),
      ],
      ['Prompts', 'house-style.md', 'text/markdown', btoa('Short sentences. No jargon.\n')],
    ],
    trashed: [
      ['Old ideas.md', 'Things I no longer need.\n\n- [ ] Learn the banjo', 'u-ana', 3],
      ['Projects/Draft plan.md', 'A first draft, replaced by [[Notes app]].', 'u-dev', 27],
    ],
    notes: [
      [
        'Start here.md',
        `This library runs on the **mock API**: everything lives in memory and resets on reload.

Links between notes use double brackets, like [[Notes app]] or [[Reading/Reading list|my reading list]].
A link to a note that doesn't exist yet looks dimmed: [[Someday maybe]]. Click it to create it.

## Try these
- [ ] Press Ctrl-K (or ⌘K) and type a few letters of a note title
- [ ] Type \`[[\` to link another note
- [x] Open the history from the note menu
- Use *Go to heading* in the note menu (⋯) to jump between headings

#welcome`,
      ],
      [
        'Projects/Notes app.md',
        `A small Obsidian-like app at assistant-mcp.com, cloud-only, with a web PWA and a Flutter client.

## Milestones
1. Auth and libraries
2. Notes API
3. Web workspace, the one you are looking at
4. Links, backlinks and search

## Open questions
- How should [[Conflict policy]] work when two devices save the same note?
- Do we need _per-folder_ sharing, or are libraries enough?

See also [[Start here]] and the [design doc](https://assistant-mcp.com).

#project #web`,
      ],
      [
        'Projects/Notes app/Conflict policy.md',
        `When a save comes back with **409**, the editor shows both versions side by side.

> The later save loses: it gets a conflict prompt instead of overwriting.

Options are listed in \`web/src/conflict.ts\`. Back to [[Notes app]].

![[diagram.png]]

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
        'Prompts/Cover letter.md',
        `Write a cover letter for the {{role}} role at {{company}}, dated {{date}}.
Keep it under 250 words and follow ![[house-style.md]].`,
      ],
      [
        'Prompts/Explain simply.md',
        `---
description: 'Try it: fill in a topic here, or ask Claude to “run prompt explain simply”.'
---
Explain {{topic}} to me as if I were new to it.

Start with one sentence on what it is and why it matters, then the three ideas I need to understand it, then one concrete example. Keep it under 200 words.`,
      ],
      [
        'Prompts/Writing/Reply to an email.md',
        `Draft a reply to the email below. Tone: {{tone}}. Say yes or no to {{ask}} in the first sentence, then keep it short.

{{email}}`,
      ],
      [
        'Skills/meeting-notes/SKILL.md',
        `---
name: meeting-notes
description: 'Turns rough meeting notes into a summary with decisions and actions. Use when the user pastes notes from a meeting.'
---

# Meeting notes

1. Read the notes the user gives you.
2. Write them up in the shape of template.md in this skill: a two-line summary, the decisions, then the actions with an owner each.
3. Ask about any action that has no owner.`,
      ],
      [
        'Skills/meeting-notes/template.md',
        `## Summary
Two lines on what was decided and why.

## Decisions
- 

## Actions
- [ ] Owner: action`,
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
  { id: 'empty', name: 'Empty library', role: 'owner', notes: [] },
];
