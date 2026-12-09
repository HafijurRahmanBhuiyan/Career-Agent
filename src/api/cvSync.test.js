import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCvSync, flushAndDispose, flushBeforeAction, friendlyCvField, installCvFlushListeners } from './cvSync.js';

const record = (summary='Server summary', version=1) => ({ version, cv: { id: 'cv-1', title: 'My CV', background: 'STUDENT', templateKey: 'classic', hiddenSections: [], targetJob: '', content: { fullName: 'Ada', headline: '', contactEmail: '', phone: '', location: '', linkedinUrl: '', githubUrl: '', summary, achievements: '', referencesText: '', skills: [], languages: [], education: [], experience: [], projects: [], certifications: [], activities: [], publications: [] } } });
const deferred = () => { let resolve; const promise = new Promise((res) => { resolve=res; }); return { promise, resolve }; };

describe('CV sync', () => {
  let api, notify, onData;
  beforeEach(() => { vi.useFakeTimers(); api={get:vi.fn().mockResolvedValue(record()),replace:vi.fn().mockResolvedValue(record('Changed',2))}; notify=vi.fn(); onData=vi.fn(); });
  afterEach(() => vi.useRealTimers());
  const create = () => createCvSync({api,id:'cv-1',notify,onData});

  it('never saves before load, then debounces edits and keeps local data', async () => {
    const sync=create(); sync.update({summary:'Local'}); await vi.advanceTimersByTimeAsync(4000); expect(api.replace).not.toHaveBeenCalled();
    const loaded=await sync.load(); sync.update({...loaded,summary:'Local'}); await vi.advanceTimersByTimeAsync(1499); expect(api.replace).not.toHaveBeenCalled(); await vi.advanceTimersByTimeAsync(1);
    expect(api.replace).toHaveBeenCalledTimes(1); expect(api.replace.mock.calls[0][1].content.summary).toBe('Local'); expect(sync.getData().summary).toBe('Local');
  });

  it('serializes in-flight saves and coalesces a subsequent edit', async () => {
    const first=deferred(); api.replace.mockReturnValueOnce(first.promise).mockResolvedValueOnce(record('Second',3));
    const sync=create(); const loaded=await sync.load(); sync.update({...loaded,summary:'First'}); await vi.advanceTimersByTimeAsync(1500);
    sync.update({...loaded,summary:'Second'}); await vi.advanceTimersByTimeAsync(1500); first.resolve(record('First',2)); await Promise.resolve(); await Promise.resolve(); await vi.advanceTimersByTimeAsync(0);
    expect(api.replace).toHaveBeenCalledTimes(2); expect(api.replace.mock.calls[1][1].content.summary).toBe('Second');
  });

  it('reloads after a 409 conflict', async () => {
    const conflict=Object.assign(new Error(),{statusCode:409}); api.replace.mockRejectedValueOnce(conflict).mockResolvedValue(record());
    const sync=create(); const loaded=await sync.load(); sync.update({...loaded,summary:'Mine'}); await vi.advanceTimersByTimeAsync(1500);
    expect(api.get).toHaveBeenCalledTimes(2); expect(sync.getData().summary).toBe('Server summary');
  });

  it('retries network failures with backoff', async () => {
    api.replace.mockRejectedValueOnce(Object.assign(new Error(),{statusCode:0})).mockResolvedValue(record());
    const sync=create(); const loaded=await sync.load(); sync.update({...loaded,summary:'Retry'}); await vi.advanceTimersByTimeAsync(1500);
    expect(notify).toHaveBeenCalledWith('Could not save this CV. Retrying…'); await vi.advanceTimersByTimeAsync(999); expect(api.replace).toHaveBeenCalledTimes(1); await vi.advanceTimersByTimeAsync(1); expect(api.replace).toHaveBeenCalledTimes(2);
  });

  it('rate limits repeated validation reminders, shows changed messages, then resets after success', async () => {
    const error=(field)=>Object.assign(new Error(),{statusCode:400,code:'VALIDATION_ERROR',details:[{field,message:'is invalid'}]});
    api.replace.mockRejectedValueOnce(error('summary')).mockRejectedValueOnce(error('summary')).mockRejectedValueOnce(error('projects.0.url')).mockRejectedValueOnce(error('projects.0.url')).mockResolvedValueOnce(record()).mockRejectedValueOnce(error('projects.0.url'));
    const sync=create(); const loaded=await sync.load();
    sync.update({...loaded,summary:'1'}); await sync.flush(); expect(notify).toHaveBeenCalledTimes(1); expect(sync.getData().summary).toBe('1');
    const attempts=api.replace.mock.calls.length; await vi.advanceTimersByTimeAsync(1000); expect(api.replace).toHaveBeenCalledTimes(attempts);
    sync.update({...sync.getData(),summary:'2'}); await sync.flush(); expect(notify).toHaveBeenCalledTimes(1);
    sync.update({...sync.getData(),summary:'3'}); await sync.flush(); expect(notify).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now()+30_001); sync.update({...sync.getData(),summary:'4'}); await sync.flush(); expect(notify).toHaveBeenCalledTimes(3);
    sync.update({...sync.getData(),summary:'5'}); await sync.flush();
    sync.update({...sync.getData(),summary:'6'}); await sync.flush(); expect(notify).toHaveBeenCalledTimes(4);
  });

  it('maps profile and CV validation paths to friendly names', () => {
    expect(friendlyCvField('content.education.0.institute')).toBe('Education 1: Institute');
    expect(friendlyCvField('content.experience.1.company')).toBe('Experience 2: Company');
    expect(friendlyCvField('content.projects.0.url')).toBe('Project 1: Link');
    expect(friendlyCvField('content.skills.2')).toBe('Skill 3');
    expect(friendlyCvField('content.languages.0')).toBe('Language 1');
    expect(friendlyCvField('title')).toBe('CV title');
    expect(friendlyCvField('targetJob')).toBe('Target job');
    expect(friendlyCvField('custom.path')).toBe('custom.path');
  });

  it('flushes exactly one pending edit before disposing on unmount', async () => {
    const sync=create(); const loaded=await sync.load(); sync.update({...loaded,summary:'Unmounted edit'});
    await flushAndDispose(sync);
    expect(api.replace).toHaveBeenCalledTimes(1);
    expect(api.replace.mock.calls[0][1].content.summary).toBe('Unmounted edit');
    expect(sync.getData().summary).toBe('Unmounted edit');
  });

  it('flushes edits before continuing and blocks the action when the save fails', async () => {
    const sync=create(); const loaded=await sync.load(); sync.update({...loaded,summary:'Before switch'});
    const order=[]; api.replace.mockImplementationOnce(async()=>{order.push('save');return record('Saved',2);});
    const action=vi.fn(()=>order.push('switch'));
    await flushBeforeAction(sync,action,notify,'Could not save before switching');
    expect(api.replace).toHaveBeenCalledTimes(1);
    expect(api.replace.mock.calls[0][1].content.summary).toBe('Before switch');
    expect(action).toHaveBeenCalledOnce();
    expect(order).toEqual(['save','switch']);

    api.replace.mockRejectedValueOnce(Object.assign(new Error(),{statusCode:400,code:'VALIDATION_ERROR',details:[{field:'summary',message:'is invalid'}]}));
    sync.update({...sync.getData(),summary:'Blocked switch'});
    await flushBeforeAction(sync,action,notify,'Could not save before switching');
    expect(action).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith('Could not save before switching');
    expect(sync.getData().summary).toBe('Blocked switch');
  });

  it('flushes on hide and pagehide with keepalive and removes listeners', async () => {
    const sync=create(); const loaded=await sync.load(); sync.update({...loaded,summary:'Closing edit'});
    const handlers={}; const removed=[];
    const documentRef={visibilityState:'hidden',addEventListener:(name,fn)=>{handlers[`document:${name}`]=fn;},removeEventListener:(name)=>removed.push(`document:${name}`)};
    const windowRef={addEventListener:(name,fn)=>{handlers[`window:${name}`]=fn;},removeEventListener:(name)=>removed.push(`window:${name}`)};
    const remove=installCvFlushListeners(sync,documentRef,windowRef);
    handlers['document:visibilitychange'](); handlers['window:pagehide']();
    await vi.runAllTimersAsync(); await Promise.resolve();
    expect(api.replace).toHaveBeenCalledTimes(1);
    expect(api.replace.mock.calls[0][2]).toEqual({keepalive:true});
    remove();
    expect(removed).toEqual(['document:visibilitychange','window:pagehide']);
  });

  it('does not save after dispose when there is no pending edit or duplicate a completed flush', async () => {
    const sync=create(); await sync.load();
    await Promise.all([sync.flush(),sync.flush()]);
    sync.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.replace).not.toHaveBeenCalled();
  });
});
