import { describe, it, expect, vi } from 'vitest';
import { aiApi } from './ai.js';
import { buildInboxQuery, flashText, formatInboxDate, getEnabledProviderNames, gmailWebUrl, isAllowedGoogleAuthorizeUrl, normalizeEmailList, normalizeGmailStatus, normalizeSummary, taskText } from './inbox.js';

describe('inbox api helpers', () => {
  it('normalizes gmail status and flash', () => {
    expect(normalizeGmailStatus({configured:true,connected:true,account:{email:'a@example.com'},flash:{type:'success',code:'connected'}}).account.email).toBe('a@example.com');
    expect(flashText({type:'error',code:'scope_missing'})).toMatch(/read access/);
  });
  it('validates authorize host and builds gmail link', () => {
    expect(isAllowedGoogleAuthorizeUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1')).toBe(true);
    expect(isAllowedGoogleAuthorizeUrl('https://evil.example')).toBe(false);
    expect(gmailWebUrl('abc123')).toContain('mail.google.com/mail/u/0/#all/abc123');
  });
  it('builds query and normalizes list/summary', () => {
    expect(buildInboxQuery({category:'INTERVIEW',needsAction:true,handled:false,q:'Acme%',cursor:'c',limit:10})).toContain('category=INTERVIEW');
    const list = normalizeEmailList({items:[{id:'1',gmailMessageId:'m',threadId:'t',fromAddress:'a@b.com',subject:'s',receivedAt:'2026-01-01T00:00:00Z',category:'INTERVIEW',summary:'ok',actionRequired:false,handled:false,importantDates:[]}],nextCursor:'n'});
    expect(list.items[0].subject).toBe('s');
    expect(normalizeSummary({total:1,unhandledActions:1,byCategory:{INTERVIEW:1},upcoming:[]}).byCategory.INTERVIEW).toBe(1);
  });
  it('maps task text', () => {
    expect(taskText({status:'RUNNING',progress:40})).toMatch(/40%/);
    expect(taskText({status:'FAILED',errorCode:'AI_NOT_CONFIGURED'})).toMatch(/AI provider/);
    expect(taskText({status:'FAILED',errorCode:'AI_UNAVAILABLE'})).toMatch(/AI providers could not classify/);
    expect(taskText({status:'FAILED',errorCode:'UPSTREAM_UNAVAILABLE'})).toMatch(/Gmail or Google/);
    expect(taskText({status:'SUCCEEDED',result:{added:2,failed:3,skipped:1}})).toBe('Added 2 emails, 3 could not be classified. Run Sync again.');
    expect(taskText({status:'SUCCEEDED',result:{added:2,failed:0,skipped:1}})).toBe('Added 2 emails.');
    expect(taskText({status:'SUCCEEDED',result:{added:0,failed:0,skipped:3}})).toBe('No new career emails.');
  });
  it('formats date-only and UTC-midnight dates without shifting across time zones', () => {
    for (const timeZone of ['Asia/Dhaka', 'America/Los_Angeles']) {
      expect(formatInboxDate('2027-01-05', timeZone)).toBe('Jan 5, 2027');
      expect(formatInboxDate('2027-01-05T00:00:00.000Z', timeZone)).toBe('Jan 5, 2027');
    }
    expect(formatInboxDate('2027-01-05T15:00:00.000Z', 'Asia/Dhaka')).toContain('9:00 PM');
    expect(formatInboxDate('2027-01-05T15:00:00.000Z', 'America/Los_Angeles')).toContain('7:00 AM');
  });
  it('lists only enabled providers with keys for the consent text', async () => {
    const spy = vi.spyOn(aiApi, 'list').mockResolvedValue({
      items: [
        { kind: 'openai', displayName: 'OpenAI', enabled: true, hasKey: true },
        { kind: 'anthropic', displayName: 'Anthropic', enabled: true, hasKey: false },
        { kind: 'gemini', displayName: 'Gemini', enabled: false, hasKey: true },
      ],
      catalog: [],
      limit: 20,
    });
    expect(await getEnabledProviderNames()).toEqual(['OpenAI']);
    spy.mockRestore();
  });
});
