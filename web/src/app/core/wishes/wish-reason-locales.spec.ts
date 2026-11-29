import { describe, expect, it } from 'vitest';

import de from '../../../../public/i18n/de.json';
import en from '../../../../public/i18n/en.json';
import {
  WISH_BOT_ACTIVATION_ERRORS,
  WISH_BOT_SUSPENDED_REASONS,
  WISH_FAILED_REASONS,
  WISH_PENDING_HINTS,
  WISH_PRESENTED_REASONS,
} from './wish.model';

/** The keys under one node, as a sorted list; `other` is the fallback every group carries. */
function keysOf(node: unknown): string[] {
  return Object.keys(node as Record<string, unknown>).sort();
}

const GROUPS: {
  name: string;
  values: readonly string[];
  /** The open wish's hints have no neutral line: an unknown hint says nothing. */
  fallback: boolean;
  node: (l: typeof de) => unknown;
}[] = [
  {
    name: 'wishes.reason',
    values: [...WISH_PRESENTED_REASONS, ...WISH_FAILED_REASONS],
    fallback: true,
    node: (l) => l.wishes.reason,
  },
  {
    name: 'wishes.pending.hint',
    values: WISH_PENDING_HINTS,
    fallback: false,
    node: (l) => l.wishes.pending.hint,
  },
  {
    name: 'wishes.bot.suspended',
    values: WISH_BOT_SUSPENDED_REASONS,
    fallback: true,
    node: (l) => l.wishes.bot.suspended,
  },
  {
    name: 'wishes.bot.activationError',
    values: WISH_BOT_ACTIVATION_ERRORS,
    fallback: true,
    node: (l) => l.wishes.bot.activationError,
  },
];

describe('reason texts in both locales (AK104)', () => {
  describe.each([
    ['de', de],
    ['en', en],
  ])('%s', (_name, locale) => {
    it.each(GROUPS)('$name has a text for every value of its list, and the fallback', (group) => {
      const node = group.node(locale as typeof de) as Record<string, unknown>;
      for (const value of group.values) {
        expect(typeof node[value], `${group.name}.${value}`).toBe('string');
        expect((node[value] as string).length).toBeGreaterThan(0);
      }
      expect(typeof node['other'], `${group.name}.other`).toBe(
        group.fallback ? 'string' : 'undefined',
      );
    });

    it.each(GROUPS)(
      '$name holds no text without a value in the list (no drift the other way)',
      (group) => {
        const allowed = new Set([...group.values, 'other', 'none']);
        const stray = keysOf(group.node(locale as typeof de)).filter((key) => !allowed.has(key));
        expect(stray).toEqual([]);
      },
    );
  });

  it.each(GROUPS)('$name has the same keys in German and English', (group) => {
    expect(keysOf(group.node(de))).toEqual(keysOf(group.node(en)));
  });

  it('has the labels and the confirmation of the two bot actions in both languages', () => {
    for (const locale of [de, en]) {
      expect(locale.wishes.actions.recheck).toBeTruthy();
      expect(locale.wishes.actions.botRemove).toBeTruthy();
      expect(locale.wishes.confirm.botRemove).toContain('{{ name }}');
    }
  });

  it('names the card action that writes differently from the read-only "Erneut prüfen"', () => {
    expect(de.wishes.actions.recheck).not.toBe(de.wishes.bot.recheck);
    expect(en.wishes.actions.recheck).not.toBe(en.wishes.bot.recheck);
  });
});
