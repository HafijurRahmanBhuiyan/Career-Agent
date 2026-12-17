import { apiFetch } from './client.js';

const FLASH_TEXT={connected:'LinkedIn connected.',access_denied:'LinkedIn access was not granted.',invalid_state:'LinkedIn connection expired or could not be verified.',exchange_failed:'LinkedIn connection failed. Try again.',issuer_mismatch:'LinkedIn returned an unexpected response. Try connecting again.',scope_missing:'LinkedIn did not grant post publishing permission. No connection was saved.',account_in_use:'That LinkedIn account is already connected to another user.'};
const FAILURE_TEXT={DUPLICATE_POST:'LinkedIn rejected this as a duplicate post.',RATE_LIMITED:'LinkedIn limit reached. Try again later.',INTEGRATION_REAUTH_REQUIRED:'LinkedIn access expired. Reconnect.',PUBLISH_REJECTED:'LinkedIn rejected this post. Edit it and try again.',PUBLISH_UNCERTAIN:'We could not confirm whether LinkedIn published this post. Check your LinkedIn profile before trying again.'};
export function normalizeLinkedinStatus(value={}){return{configured:value.configured===true,connected:value.connected===true,status:value.status||null,account:value.account||null,flash:value.flash&&typeof value.flash==='object'?value.flash:null}}
export function normalizeLinkedinPosts(value={}){return{items:Array.isArray(value.items)?value.items.filter(item=>item&&typeof item==='object'):[],maxPosts:Number.isInteger(value.maxPosts)?value.maxPosts:100}}
export function normalizeLinkedinPost(value={}){return value?.post&&typeof value.post==='object'?{post:value.post,postUrl:typeof value.postUrl==='string'?value.postUrl:null}:value}
export function isAllowedLinkedinAuthorizeUrl(value,configuredBase='https://www.linkedin.com'){if(typeof value!=='string')return false;try{const target=new URL(value),base=new URL(configuredBase);return target.protocol==='https:'&&!target.username&&!target.password&&(target.hostname==='www.linkedin.com'||target.host===base.host)&&target.pathname==='/oauth/v2/authorization'}catch{return false}}
export function linkedinFlashText(flash){return flash?.type==='success'?FLASH_TEXT[flash.code]||'LinkedIn connection updated.':FLASH_TEXT[flash?.code]||''}
export function linkedinFailureText(code){return FAILURE_TEXT[code]||'LinkedIn could not publish this post. Review it and try again.'}
export function canReviewAndPublish({saved=false,connected=false,publishing=false}={}){return saved&&connected&&!publishing}
export function postCharacterCount(text=''){return String(text).length}
export function postLengthHint(text=''){return String(text).length>1300?'Shorter posts usually perform better.':''}
export async function approveThenPublish(id,version,{approvePost=approveLinkedinPost,publishPost=publishLinkedinPost}={}){const approved=await approvePost(id,version);return publishPost(id,approved.version)}
export function getLinkedinStatus(){return apiFetch('/integrations/linkedin').then(normalizeLinkedinStatus)}
export function connectLinkedin(){return apiFetch('/integrations/linkedin/connect',{method:'POST'})}
export function disconnectLinkedin(){return apiFetch('/integrations/linkedin',{method:'DELETE'})}
export function getLinkedinPosts(){return apiFetch('/linkedin/posts').then(normalizeLinkedinPosts)}
export function createLinkedinPost(content){return apiFetch('/linkedin/posts',{method:'POST',body:{content}})}
export function updateLinkedinPost(id,version,content){return apiFetch(`/linkedin/posts/${encodeURIComponent(id)}`,{method:'PUT',body:{version,content}})}
export function deleteLinkedinPost(id){return apiFetch(`/linkedin/posts/${encodeURIComponent(id)}`,{method:'DELETE'})}
export function approveLinkedinPost(id,version){return apiFetch(`/linkedin/posts/${encodeURIComponent(id)}/approve`,{method:'POST',body:{version}})}
export function publishLinkedinPost(id,version){return apiFetch(`/linkedin/posts/${encodeURIComponent(id)}/publish`,{method:'POST',body:{version}}).then(normalizeLinkedinPost)}
