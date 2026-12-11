import { describe, expect, it } from 'vitest';
import { formatRoute, parseRoute, publicTokenOf } from '../src/route';

describe('M9 routes', () => {
  it('parses and formats the trash and tasks views of a vault', () => {
    expect(parseRoute('/v/abc/trash')).toEqual({ vaultId: 'abc', view: 'trash' });
    expect(parseRoute('/v/abc/tasks')).toEqual({ vaultId: 'abc', view: 'tasks' });
    expect(formatRoute({ vaultId: 'a b', view: 'trash' })).toBe('/v/a%20b/trash');
    expect(formatRoute({ vaultId: 'a', view: 'tasks' })).toBe('/v/a/tasks');
    expect(parseRoute('/v/abc/other')).toEqual({});
  });

  it('parses and formats the prompt library of a vault', () => {
    expect(parseRoute('/v/abc/prompts')).toEqual({ vaultId: 'abc', view: 'prompts' });
    expect(formatRoute({ vaultId: 'abc', view: 'prompts' })).toBe('/v/abc/prompts');
  });

  it('parses and formats the skills of a vault', () => {
    expect(parseRoute('/v/abc/skills')).toEqual({ vaultId: 'abc', view: 'skills' });
    expect(formatRoute({ vaultId: 'abc', view: 'skills' })).toBe('/v/abc/skills');
  });

  it('parses the share target, which has no vault yet', () => {
    expect(parseRoute('/share')).toEqual({ view: 'share' });
    expect(formatRoute({ view: 'share' })).toBe('/share');
  });

  it('recognises public pages before anything else', () => {
    expect(publicTokenOf('/p/abc_DEF-123')).toBe('abc_DEF-123');
    expect(publicTokenOf('/p/abc/')).toBe('abc');
    expect(publicTokenOf('/p/')).toBeUndefined();
    expect(publicTokenOf('/v/x')).toBeUndefined();
    expect(publicTokenOf('/p/a%20b')).toBe('a b');
  });
});
