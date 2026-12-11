import { describe, expect, it } from 'vitest';
import type { NoteMeta, TreeFile } from '../src/api';
import {
  filterSkills,
  isSkillPath,
  NEW_SKILL_BODY,
  parseSkill,
  skillDirOf,
  skillFiles,
  skillFolderDir,
  skillName,
  skillNote,
  skillRow,
} from '../src/skills';

const meta = (path: string, id = path): NoteMeta => ({
  id,
  path,
  title: '',
  tags: [],
  version: 1,
  updatedAt: '2026-12-01T00:00:00Z',
  updatedBy: 'u1',
});
const file = (folder: string, name: string, size = 10, contentType = 'image/png'): TreeFile => ({
  id: `${folder}/${name}`,
  name,
  folder,
  size,
  contentType,
});

const PDF = `---
name: pdf-forms
description: Fills in PDF forms. Use when the user asks to fill a form.
---

# Filling forms

Read [[reference]] first.
`;

describe('skills', () => {
  it('knows skill paths, any case', () => {
    expect(isSkillPath('Skills/pdf/SKILL.md')).toBe(true);
    expect(isSkillPath('skills/pdf/ref/forms.md')).toBe(true);
    expect(isSkillPath('Notes/Skills/pdf/SKILL.md')).toBe(false);
    expect(isSkillPath('Skills.md')).toBe(false);
  });

  it('a skill is SKILL.md one level below Skills/, no deeper', () => {
    expect(skillDirOf('Skills/pdf/SKILL.md')).toBe('pdf');
    expect(skillDirOf('skills/PDF tools/skill.md')).toBe('PDF tools');
    expect(skillDirOf('Skills/SKILL.md')).toBeUndefined();
    expect(skillDirOf('Skills/pdf/inner/SKILL.md')).toBeUndefined();
    expect(skillDirOf('Skills/pdf/README.md')).toBeUndefined();
    expect(skillDirOf('Other/pdf/SKILL.md')).toBeUndefined();
  });

  it('a skill folder is one level below Skills/', () => {
    expect(skillFolderDir('Skills/pdf')).toBe('pdf');
    expect(skillFolderDir('skills/pdf')).toBe('pdf');
    expect(skillFolderDir('Skills')).toBeUndefined();
    expect(skillFolderDir('Skills/pdf/ref')).toBeUndefined();
  });

  it('parses a good skill: name, description, instructions, no problems', () => {
    expect(parseSkill('Skills/pdf/SKILL.md', PDF)).toEqual({
      dir: 'pdf',
      name: 'pdf-forms',
      description: 'Fills in PDF forms. Use when the user asks to fill a form.',
      instructions: '# Filling forms\n\nRead [[reference]] first.',
      problems: [],
    });
  });

  it('reports each problem', () => {
    const of = (body: string) => parseSkill('Skills/x/SKILL.md', body).problems;
    expect(of('Just text.')).toEqual([
      'No name in the frontmatter.',
      'No description in the frontmatter.',
    ]);
    expect(of('---\nname: PDF Forms\ndescription: d\n---\n')).toEqual([
      'The name may only use lowercase letters, digits and hyphens.',
    ]);
    expect(of(`---\nname: ${'a'.repeat(65)}\ndescription: d\n---\n`)).toEqual([
      'The name is over 64 characters.',
    ]);
    expect(of(`---\nname: a\ndescription: ${'d'.repeat(1025)}\n---\n`)).toEqual([
      'The description is over 1024 characters.',
    ]);
    expect(of(`---\nname: ${'a'.repeat(64)}\ndescription: ${'d'.repeat(1024)}\n---\n`)).toEqual([]);
  });

  it("lists the skill's other notes and files, any depth, by path in the skill", () => {
    const notes = [
      meta('Skills/pdf/SKILL.md'),
      meta('Skills/pdf/reference.md'),
      meta('skills/PDF/forms/fields.md'),
      meta('Skills/pdf-old/SKILL.md'),
      meta('Skills/other/SKILL.md'),
      meta('Notes/pdf.md'),
    ];
    const files = [
      file('Skills/pdf', 'logo.png', 7),
      file('Skills/pdf/forms', 'w9.pdf', 20, 'application/pdf'),
      file('Skills/other', 'x.png'),
      file('', 'y.png'),
    ];
    expect(skillFiles('pdf', { notes, files })).toEqual([
      { path: 'forms/fields.md', kind: 'note', id: 'skills/PDF/forms/fields.md' },
      {
        path: 'forms/w9.pdf',
        kind: 'file',
        id: 'Skills/pdf/forms/w9.pdf',
        size: 20,
        contentType: 'application/pdf',
      },
      {
        path: 'logo.png',
        kind: 'file',
        id: 'Skills/pdf/logo.png',
        size: 7,
        contentType: 'image/png',
      },
      { path: 'reference.md', kind: 'note', id: 'Skills/pdf/reference.md' },
    ]);
  });

  it('writes a SKILL.md that parses back, any description', () => {
    const body = skillNote('my-skill', "It's: a test\nover lines", 'Do it.');
    expect(body).toBe(
      "---\nname: my-skill\ndescription: 'It''s: a test over lines'\n---\n\nDo it.\n",
    );
    expect(parseSkill('Skills/my-skill/SKILL.md', body)).toMatchObject({
      name: 'my-skill',
      description: "It's: a test over lines",
      instructions: 'Do it.',
      problems: [],
    });
    expect(parseSkill('Skills/x/SKILL.md', skillNote('x', 'd', NEW_SKILL_BODY)).problems).toEqual(
      [],
    );
  });

  it('makes a valid name from what the user typed', () => {
    expect(skillName('  PDF Forms!  ')).toBe('pdf-forms');
    expect(skillName('Résumé -- writer')).toBe('resume-writer');
    expect(skillName('!!!')).toBe('');
    expect(skillName('a'.repeat(80))).toHaveLength(64);
  });

  it('builds library rows and filters them', () => {
    const notes = [meta('Skills/pdf/SKILL.md', 's'), meta('Skills/pdf/ref.md', 'r')];
    const row = skillRow(notes[0] as NoteMeta, PDF, skillFiles('pdf', { notes, files: [] }));
    expect(row).toMatchObject({
      id: 's',
      dir: 'pdf',
      name: 'pdf-forms',
      files: 1,
      problems: [],
      loaded: true,
    });
    const bare = skillRow(meta('Skills/new/SKILL.md', 'n'), undefined, []);
    expect(bare).toMatchObject({ dir: 'new', name: 'new', description: '', loaded: false });
    expect(filterSkills([row, bare], 'FORM').map((r) => r.id)).toEqual(['s']);
    expect(filterSkills([row, bare], '').map((r) => r.id)).toEqual(['s', 'n']);
  });
});
