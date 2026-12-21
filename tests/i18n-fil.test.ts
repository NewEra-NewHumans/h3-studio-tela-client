import { describe, it, expect } from 'vitest';
import { t, I18N_KEYS, LANGS, normalizeLang } from '../src/lib/i18n';

describe('i18n zh/en/fil (+zh-tw) completeness', () => {
  it('offers zh (default), en, fil and keeps zh-tw', () => {
    expect(LANGS).toEqual(['zh', 'en', 'fil', 'zh-tw']);
    expect(normalizeLang('fil')).toBe('fil');
    expect(normalizeLang('en')).toBe('en');
    expect(normalizeLang('zh-tw')).toBe('zh-tw');
    expect(normalizeLang(undefined)).toBe('zh');
    expect(normalizeLang('xx')).toBe('zh');
  });
  it('every language carries identical non-empty keys', () => {
    expect(I18N_KEYS.length).toBeGreaterThan(300);
    for (const lang of LANGS) {
      const dict = t(lang) as Record<string, string>;
      expect(Object.keys(dict).sort()).toEqual([...I18N_KEYS].sort());
      for (const k of I18N_KEYS) {
        expect(typeof dict[k]).toBe('string');
        expect(dict[k].trim().length).toBeGreaterThan(0);
      }
    }
  });
  it('filipino strings are real translations, not copies of en/zh', () => {
    const fil = t('fil') as Record<string, string>;
    const en = t('en') as Record<string, string>;
    const zh = t('zh') as Record<string, string>;
    expect(fil.uiLanguage).toBe('Wika ng interface');
    expect(fil.settings).not.toBe(en.settings);
    expect(fil.submit).not.toBe(zh.submit);
    const sameAsEn = I18N_KEYS.filter((k) => fil[k] === en[k]);
    // Only proper nouns / technical terms may coincide (HuggingFace, CFG, …).
    expect(sameAsEn.length).toBeLessThan(I18N_KEYS.length * 0.15);
    const hasCjk = I18N_KEYS.filter((k) => /[\u4e00-\u9fff]/.test(fil[k]));
    expect(hasCjk).toEqual([]);
  });
});
