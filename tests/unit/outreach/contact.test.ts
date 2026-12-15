import { describe, expect, it } from 'vitest';
import { contactText, normalizePhone, normalizeSite, ownSite } from '@roi-dealer/outreach';

describe('open-data contact fields (phase 44)', () => {
  it('writes US phones as +1 and keeps other numbers written with +', () => {
    expect(normalizePhone('(813) 555-0102')).toBe('+18135550102');
    expect(normalizePhone('813.555.0102')).toBe('+18135550102');
    expect(normalizePhone('1-813-555-0102')).toBe('+18135550102');
    expect(normalizePhone('+1 813-555-0101')).toBe('+18135550101');
    expect(normalizePhone('+44 20 7946 0000')).toBe('+442079460000');
    expect(normalizePhone('555-0102')).toBeUndefined();
    expect(normalizePhone('813-555-0102 ext 12')).toBeUndefined();
    expect(normalizePhone('+1 23')).toBeUndefined();
  });

  it('keeps only an http(s) site of the company’s own domain', () => {
    expect(normalizeSite('https://roof-one.example')).toBe('https://roof-one.example/');
    expect(normalizeSite('roof-one.example/about#team')).toBe('http://roof-one.example/about');
    expect(normalizeSite('ftp://roof-one.example')).toBeUndefined();
    expect(normalizeSite('https://user:secret@roof-one.example')).toBeUndefined();
    expect(normalizeSite('http://roof-one.example:8080/')).toBeUndefined();
    expect(normalizeSite('http://localhost/')).toBeUndefined();
    expect(normalizeSite('https://www.facebook.com/roofone')).toBeUndefined();
    expect(normalizeSite('https://m.yelp.com/biz/roof-one')).toBeUndefined();
    expect(normalizeSite('https://linktr.ee/roofone')).toBeUndefined();
    expect(normalizeSite(`https://roof-one.example/${'a'.repeat(300)}`)).toBeUndefined();
    expect(normalizeSite('   ')).toBeUndefined();
  });

  it('takes the first own site of a record', () => {
    expect(ownSite(['https://facebook.com/roofone', 'https://roof-one.example'])).toBe(
      'https://roof-one.example/',
    );
    expect(ownSite(['https://instagram.com/roofone'])).toBeUndefined();
    expect(ownSite([])).toBeUndefined();
  });

  it('makes names and addresses one clean line of the column’s length', () => {
    expect(contactText('  Roof\tOne\n LLC ', 'business')).toBe('Roof One LLC');
    expect(contactText('a'.repeat(250), 'business')).toHaveLength(200);
    expect(contactText('b'.repeat(350), 'address')).toHaveLength(300);
    expect(contactText('   ', 'business')).toBeUndefined();
    expect(contactText(undefined, 'address')).toBeUndefined();
  });
});
