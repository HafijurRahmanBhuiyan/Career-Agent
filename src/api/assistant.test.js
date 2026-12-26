import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch, analysis, linkedin, save }=vi.hoisted(()=>({apiFetch:vi.fn(),analysis:vi.fn(),linkedin:vi.fn(),save:vi.fn()}));
vi.mock('./client.js',()=>({apiFetch}));
vi.mock('./integrations.js',()=>({startGithubAnalysis:analysis}));
vi.mock('./linkedin.js',()=>({generateLinkedinPost:linkedin}));
vi.mock('./jobs.js',()=>({saveJob:save}));
import { ASSISTANT_PROMPTS, TOOL_LABELS, assistantErrorText, chatBody, confirmAssistantAction, deleteConversation, executeAssistantAction, getConversation, getConversations, getAssistantSettings, normalizeConversation, normalizeConversations, restoreDraftOnFailure, saveAssistantSettings, sendAssistantMessage } from './assistant.js';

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
});
