import { API_BASE_PATH, ApiError, apiFetch, getCsrfToken } from './client.js';
import { readSseStream } from './sse.js';
import { startGithubAnalysis } from './integrations.js';
import { generateLinkedinPost } from './linkedin.js';
import { saveJob } from './jobs.js';

export const ASSISTANT_PROMPTS=['What jobs fit my profile?','Review my profile and CV','Which skills am I missing for my saved jobs?','Help me plan the next 30 days','Prepare me for an interview','Which of my projects should I post about?'];
export const TOOL_LABELS={get_profile:'profile',list_cvs:'CVs',get_cv:'CV',search_jobs:'jobs',list_saved_jobs:'saved jobs',get_job:'job',skill_gap:'skill gaps',list_repo_analyses:'repository analyses',get_repo_analysis:'repository analysis',list_inbox:'inbox',list_linkedin_drafts:'LinkedIn drafts',search_my_data:'your data'};
export function assistantErrorText(error){if(error?.code==='AI_NOT_CONFIGURED')return'Add an API key in AI Providers first';if(error?.code==='AI_LIMIT_REACHED')return'Daily AI limit reached';if(error?.statusCode===429||error?.code==='RATE_LIMITED')return'Too many messages. Try again in a minute.';if(error?.code==='AI_UNAVAILABLE')return'AI providers are temporarily unavailable. Try again.';if(error?.statusCode===502||error?.code==='AI_INVALID_RESPONSE')return"The assistant's answer was not usable. Try again.";return'Could not send the message. Try again.'}
export function chatBody(message,conversationId){return{message:String(message||'').trim().slice(0,2000),...(conversationId?{conversationId}: {})}}
export function normalizeConversations(value={}){return{items:Array.isArray(value.items)?value.items:[],max:Number(value.max)||50}}
export function normalizeConversation(value={}){return{conversation:value.conversation||null,messages:Array.isArray(value.messages)?value.messages:[]}}
export function restoreDraftOnFailure(currentDraft,sentMessage){return currentDraft?currentDraft:sentMessage}
export function getConversations(){return apiFetch('/assistant/conversations').then(normalizeConversations)}
export function getConversation(id){return apiFetch(`/assistant/conversations/${encodeURIComponent(id)}`).then(normalizeConversation)}
export function sendAssistantMessage(message,conversationId){return apiFetch('/assistant/chat',{method:'POST',body:chatBody(message,conversationId)})}
export class AssistantStreamDisconnectError extends Error{constructor(){super('Connection lost');this.name='AssistantStreamDisconnectError';this.code='NETWORK_ERROR';this.statusCode=0;this.streamDisconnected=true}}
function canUseAssistantStream(){return typeof fetch==='function'&&typeof ReadableStream!=='undefined'&&typeof Response!=='undefined'&&'body'in Response.prototype}
export async function sendAssistantMessageStream(message,conversationId,handlers={}){if(!canUseAssistantStream())return sendAssistantMessage(message,conversationId);const body=chatBody(message,conversationId);let response;try{response=await fetch(`${API_BASE_PATH}/assistant/chat/stream`,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-csrf-token':getCsrfToken()??''},body:JSON.stringify(body)})}catch{throw new AssistantStreamDisconnectError()}
const type=response.headers?.get?.('content-type')||'';if(!type.includes('text/event-stream')||!response.body||typeof response.body.getReader!=='function')return sendAssistantMessage(message,conversationId);
let saved=null;try{await readSseStream(response,(event)=>{const data=event.data||{};if(event.event==='status')handlers.onStatus?.(data.status,data.tools);else if(event.event==='delta')handlers.onDelta?.(data.text);else if(event.event==='reset')handlers.onReset?.();else if(event.event==='done'){saved=data;return false}else if(event.event==='error')throw new ApiError(Number(data.status)||500,data.code||'REQUEST_FAILED',data.message||'Request failed',data.requestId??null)})}catch(error){if(error instanceof ApiError)throw error;throw new AssistantStreamDisconnectError()}
if(!saved)throw new AssistantStreamDisconnectError();return saved}
export function deleteConversation(id){return apiFetch(`/assistant/conversations/${encodeURIComponent(id)}`,{method:'DELETE'})}
export function getAssistantSettings(){return apiFetch('/assistant/settings')}
export function saveAssistantSettings(careerGoal){return apiFetch('/assistant/settings',{method:'PUT',body:{careerGoal:careerGoal==null?null:String(careerGoal).slice(0,1000)}})}
export function confirmAssistantAction(armed,key){return armed===key}
export async function executeAssistantAction(action,{go=()=>{},analysis=startGithubAnalysis,linkedin=generateLinkedinPost,save=saveJob}={}){if(action?.type==='OPEN_PAGE'){go(action.params.page);return}if(action?.type==='ANALYZE_REPO'){return analysis({repoIds:[action.params.repoId]})}if(action?.type==='DRAFT_LINKEDIN_FROM_REPO'){const result=await linkedin({mode:'REPO',repoId:action.params.repoId});go('linkedin');return result}if(action?.type==='SAVE_JOB')return save({source:action.params.source,externalId:action.params.externalId});throw new Error('Unsupported action')}
