import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch, analysis, linkedin, save, ApiError }=vi.hoisted(()=>({
  apiFetch:vi.fn(),analysis:vi.fn(),linkedin:vi.fn(),save:vi.fn(),
  ApiError:class ApiError extends Error{constructor(statusCode,code,message,requestId){super(message);this.statusCode=statusCode;this.code=code;this.requestId=requestId}},
}));
vi.mock('./client.js',()=>({apiFetch,ApiError,API_BASE_PATH:'/api/v1',getCsrfToken:()=>'csrf-token'}));
vi.mock('./integrations.js',()=>({startGithubAnalysis:analysis}));
vi.mock('./linkedin.js',()=>({generateLinkedinPost:linkedin}));
vi.mock('./jobs.js',()=>({saveJob:save}));
import { ASSISTANT_PROMPTS, TOOL_LABELS, AssistantStreamDisconnectError, assistantErrorText, chatBody, confirmAssistantAction, deleteConversation, executeAssistantAction, getConversation, getConversations, getAssistantSettings, normalizeConversation, normalizeConversations, restoreDraftOnFailure, saveAssistantSettings, sendAssistantMessage, sendAssistantMessageStream } from './assistant.js';

function sseResponse(frames,status=200,type='text/event-stream'){
  const encoder=new TextEncoder();
  const body=new ReadableStream({start(controller){for(const frame of frames)controller.enqueue(encoder.encode(frame));controller.close()}});
  return {ok:status>=200&&status<300,status,headers:new Headers({'content-type':type}),body};
}

describe('assistant API adapters',()=>{
 beforeEach(()=>vi.clearAllMocks());
 it('sends trimmed chat bodies and omits an empty conversation id',async()=>{apiFetch.mockResolvedValue({});await sendAssistantMessage(' hello ',undefined);expect(apiFetch).toHaveBeenCalledWith('/assistant/chat',{method:'POST',body:{message:'hello'}});expect(chatBody('x'.repeat(2100),'id')).toEqual({message:'x'.repeat(2000),conversationId:'id'})});
 it('normalizes conversation lists and details',()=>{expect(normalizeConversations({items:[{id:'a'}]}).items).toHaveLength(1);expect(normalizeConversations({}).max).toBe(50);expect(normalizeConversation({messages:[{content:'x'}]}).messages).toHaveLength(1)});
 it('uses the conversation and settings endpoints with bounded settings bodies',async()=>{apiFetch.mockResolvedValue({});await getConversations();await getConversation('a/b');await deleteConversation('a/b');await getAssistantSettings();await saveAssistantSettings('g'.repeat(1200));expect(apiFetch).toHaveBeenNthCalledWith(2,'/assistant/conversations/a%2Fb');expect(apiFetch).toHaveBeenNthCalledWith(3,'/assistant/conversations/a%2Fb',{method:'DELETE'});expect(apiFetch).toHaveBeenLastCalledWith('/assistant/settings',{method:'PUT',body:{careerGoal:'g'.repeat(1000)}})});
 it('maps provider and request errors to plain messages',()=>{expect(assistantErrorText({code:'AI_NOT_CONFIGURED'})).toBe('Add an API key in AI Providers first');expect(assistantErrorText({code:'AI_LIMIT_REACHED'})).toBe('Daily AI limit reached');expect(assistantErrorText({statusCode:429})).toMatch(/Too many messages/);expect(assistantErrorText({code:'AI_UNAVAILABLE'})).toMatch(/temporarily unavailable/);expect(assistantErrorText({statusCode:502})).toMatch(/not usable/)});
 it('restores the sent message into an empty draft after failure',()=>{expect(restoreDraftOnFailure('','prompt text')).toBe('prompt text');expect(restoreDraftOnFailure('typed draft','prompt text')).toBe('typed draft')});
 it('requires a second click to confirm an action',()=>{expect(confirmAssistantAction('', 'k')).toBe(false);expect(confirmAssistantAction('k','k')).toBe(true)});
 it('routes each proposed action through its existing guarded endpoint after confirmation',async()=>{const go=vi.fn();await executeAssistantAction({type:'OPEN_PAGE',params:{page:'jobs'}},{go});await executeAssistantAction({type:'ANALYZE_REPO',params:{repoId:'r'}},{analysis});await executeAssistantAction({type:'DRAFT_LINKEDIN_FROM_REPO',params:{repoId:'r'}},{linkedin,go});await executeAssistantAction({type:'SAVE_JOB',params:{source:'ADZUNA',externalId:'j'}},{save});expect(go).toHaveBeenNthCalledWith(1,'jobs');expect(analysis).toHaveBeenCalledWith({repoIds:['r']});expect(linkedin).toHaveBeenCalledWith({mode:'REPO',repoId:'r'});expect(go).toHaveBeenNthCalledWith(2,'linkedin');expect(save).toHaveBeenCalledWith({source:'ADZUNA',externalId:'j'});await expect(executeAssistantAction({type:'DELETE',params:{}})).rejects.toThrow('Unsupported action')});
 it('exports the six suggested prompts and friendly tool labels',()=>{expect(ASSISTANT_PROMPTS).toHaveLength(6);expect(TOOL_LABELS.get_profile).toBe('profile');expect(TOOL_LABELS.search_jobs).toBe('jobs')});
  it('streams status, delta, reset and done events with credentials and CSRF',async()=>{
    const saved={conversation:{id:'c1'},assistantMessage:{content:'Final answer'}};
    const frames=[
      'event: status\ndata: {"status":"thinking"}\n\n',
      'event: status\ndata: {"status":"tools","tools":["get_profile"]}\n\n',
      'event: delta\ndata: {"text":"Draft "}\n\n',
      'event: reset\n\n',
      'event: delta\ndata: {"text":"Final "}\n\n',
      'event: delta\ndata: {"text":"answer"}\n\n',
      `event: done\ndata: ${JSON.stringify(saved)}\n\n`,
      ': heartbeat\n\n',
    ];
    const fetchMock=vi.fn().mockResolvedValue(sseResponse(frames));
    vi.stubGlobal('fetch',fetchMock);
    const status=vi.fn(),delta=vi.fn(),reset=vi.fn();
    const result=await sendAssistantMessageStream('hello','c1',{onStatus:status,onDelta:delta,onReset:reset});
    expect(result).toEqual(saved);
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/assistant/chat/stream',{
      method:'POST',credentials:'same-origin',
      headers:{'content-type':'application/json','x-csrf-token':'csrf-token'},
      body:JSON.stringify({message:'hello',conversationId:'c1'}),
    });
    expect(status.mock.calls).toEqual([['thinking',undefined],['tools',['get_profile']]]);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(delta.mock.calls).toEqual([['Draft '],['Final '],['answer']]);
    vi.unstubAllGlobals();
  });
  it('falls back to non-streaming on unsupported browser or endpoint errors',async()=>{
    const fetchMock=vi.fn().mockResolvedValue(sseResponse([''],404,'application/json'));
    vi.stubGlobal('fetch',fetchMock);
    apiFetch.mockResolvedValue({conversation:{id:'c1'}});
    expect(await sendAssistantMessageStream('hello','c1')).toEqual({conversation:{id:'c1'}});
    expect(apiFetch).toHaveBeenCalledWith('/assistant/chat',{method:'POST',body:{message:'hello',conversationId:'c1'}});
    apiFetch.mockClear();
    vi.stubGlobal('ReadableStream',undefined);
    expect(await sendAssistantMessageStream('hello','c1')).toEqual({conversation:{id:'c1'}});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
  it('maps SSE error events to ApiError and abrupt closes to a disconnect error',async()=>{
    const fetchMock=vi.fn()
      .mockResolvedValueOnce(sseResponse(['event: error\ndata: {"status":502,"code":"AI_INVALID_RESPONSE","message":"bad"}\n\n']))
      .mockResolvedValueOnce(sseResponse(['event: status\ndata: {"status":"thinking"}\n\n']))
      .mockRejectedValueOnce(new TypeError('network down'));
    vi.stubGlobal('fetch',fetchMock);
    await expect(sendAssistantMessageStream('first')).rejects.toMatchObject({statusCode:502,code:'AI_INVALID_RESPONSE'});
    await expect(sendAssistantMessageStream('second')).rejects.toBeInstanceOf(AssistantStreamDisconnectError);
    await expect(sendAssistantMessageStream('third')).rejects.toMatchObject({streamDisconnected:true,code:'NETWORK_ERROR'});
    vi.unstubAllGlobals();
  });
});
