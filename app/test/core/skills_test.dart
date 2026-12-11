import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/skills.dart';

NoteMeta meta(String path, [String? id]) => NoteMeta(
      id: id ?? path,
      path: path,
      title: '',
      tags: const [],
      version: 1,
      updatedAt: '2026-12-01T00:00:00Z',
      updatedBy: 'u1',
    );

TreeFile file(String folder, String name, [int size = 10, String contentType = 'image/png']) =>
    TreeFile(id: '$folder/$name', name: name, folder: folder, size: size, contentType: contentType);

const pdf = '---\n'
    'name: pdf-forms\n'
    'description: Fills in PDF forms. Use when the user asks to fill a form.\n'
    '---\n'
    '\n'
    '# Filling forms\n'
    '\n'
    'Read [[reference]] first.\n';

// Same cases as packages/core/test/skills.test.ts.
void main() {
  test('knows skill paths, any case', () {
    expect(isSkillPath('Skills/pdf/SKILL.md'), isTrue);
    expect(isSkillPath('skills/pdf/ref/forms.md'), isTrue);
    expect(isSkillPath('Notes/Skills/pdf/SKILL.md'), isFalse);
    expect(isSkillPath('Skills.md'), isFalse);
  });

  test('a skill is SKILL.md one level below Skills/, no deeper', () {
    expect(skillDirOf('Skills/pdf/SKILL.md'), 'pdf');
    expect(skillDirOf('skills/PDF tools/skill.md'), 'PDF tools');
    expect(skillDirOf('Skills/SKILL.md'), isNull);
    expect(skillDirOf('Skills/pdf/inner/SKILL.md'), isNull);
    expect(skillDirOf('Skills/pdf/README.md'), isNull);
    expect(skillDirOf('Other/pdf/SKILL.md'), isNull);
  });

  test('a skill folder is one level below Skills/', () {
    expect(skillFolderDir('Skills/pdf'), 'pdf');
    expect(skillFolderDir('skills/pdf'), 'pdf');
    expect(skillFolderDir('Skills'), isNull);
    expect(skillFolderDir('Skills/pdf/ref'), isNull);
  });

  test('parses a good skill: name, description, instructions, no problems', () {
    final s = parseSkill('Skills/pdf/SKILL.md', pdf);
    expect(s.dir, 'pdf');
    expect(s.name, 'pdf-forms');
    expect(s.description, 'Fills in PDF forms. Use when the user asks to fill a form.');
    expect(s.instructions, '# Filling forms\n\nRead [[reference]] first.');
    expect(s.problems, isEmpty);
  });

  test('reports each problem', () {
    List<String> of(String body) => parseSkill('Skills/x/SKILL.md', body).problems;
    expect(of('Just text.'), ['No name in the frontmatter.', 'No description in the frontmatter.']);
    expect(of('---\nname: PDF Forms\ndescription: d\n---\n'), ['The name may only use lowercase letters, digits and hyphens.']);
    expect(of('---\nname: ${'a' * 65}\ndescription: d\n---\n'), ['The name is over 64 characters.']);
    expect(of('---\nname: a\ndescription: ${'d' * 1025}\n---\n'), ['The description is over 1024 characters.']);
    expect(of('---\nname: ${'a' * 64}\ndescription: ${'d' * 1024}\n---\n'), isEmpty);
  });

  test("lists the skill's other notes and files, any depth, by path in the skill", () {
    final notes = [
      meta('Skills/pdf/SKILL.md'),
      meta('Skills/pdf/reference.md'),
      meta('skills/PDF/forms/fields.md'),
      meta('Skills/pdf-old/SKILL.md'),
      meta('Skills/other/SKILL.md'),
      meta('Notes/pdf.md'),
    ];
    final files = [
      file('Skills/pdf', 'logo.png', 7),
      file('Skills/pdf/forms', 'w9.pdf', 20, 'application/pdf'),
      file('Skills/other', 'x.png'),
      file('', 'y.png'),
    ];
    final got = skillFiles('pdf', notes: notes, files: files);
    expect([for (final f in got) (f.path, f.isNote, f.id, f.size)], [
      ('forms/fields.md', true, 'skills/PDF/forms/fields.md', 0),
      ('forms/w9.pdf', false, 'Skills/pdf/forms/w9.pdf', 20),
      ('logo.png', false, 'Skills/pdf/logo.png', 7),
      ('reference.md', true, 'Skills/pdf/reference.md', 0),
    ]);
  });

  test('writes a SKILL.md that parses back, any description', () {
    final body = skillNote('my-skill', "It's: a test\nover lines", 'Do it.');
    expect(body, "---\nname: my-skill\ndescription: 'It''s: a test over lines'\n---\n\nDo it.\n");
    final s = parseSkill('Skills/my-skill/SKILL.md', body);
    expect((s.name, s.description, s.instructions), ('my-skill', "It's: a test over lines", 'Do it.'));
    expect(s.problems, isEmpty);
    expect(parseSkill('Skills/x/SKILL.md', skillNote('x', 'd', newSkillBody)).problems, isEmpty);
  });

  test('makes a valid name from what the user typed', () {
    expect(skillName('  PDF Forms!  '), 'pdf-forms');
    expect(skillName('Résumé -- writer'), 'resume-writer');
    expect(skillName('!!!'), '');
    expect(skillName('a' * 80), hasLength(64));
  });

  test('builds rows and filters them', () {
    final notes = [meta('Skills/pdf/SKILL.md', 's'), meta('Skills/pdf/ref.md', 'r')];
    final row = skillRow(notes[0], pdf, skillFiles('pdf', notes: notes));
    expect((row.id, row.dir, row.name, row.files, row.loaded), ('s', 'pdf', 'pdf-forms', 1, true));
    expect(row.problems, isEmpty);
    final bare = skillRow(meta('Skills/new/SKILL.md', 'n'), null, const []);
    expect((bare.dir, bare.name, bare.description, bare.loaded), ('new', 'new', '', false));
    expect([for (final r in filterSkills([row, bare], 'FORM')) r.id], ['s']);
    expect([for (final r in filterSkills([row, bare], '')) r.id], ['s', 'n']);
  });
}
