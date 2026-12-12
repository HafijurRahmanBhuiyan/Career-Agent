import { apiFetch } from './client.js';

const FLASH_TEXT={connected:'GitHub connected.',access_denied:'GitHub access was not granted.',invalid_state:'GitHub connection expired or could not be verified.',exchange_failed:'GitHub connection failed. Try again.',issuer_mismatch:'GitHub returned an unexpected response. Try connecting again.',scope_too_broad:'GitHub returned more access than allowed. No connection was saved.',account_in_use:'That GitHub account is already connected to another user.',upstream_unavailable:'GitHub is temporarily unavailable.'};
const ERROR_TEXT={INTEGRATION_NOT_CONFIGURED:'GitHub integration is not configured on this server.',INTEGRATION_NOT_CONNECTED:'Connect GitHub first.',INTEGRATION_REAUTH_REQUIRED:'GitHub access expired. Reconnect.',UPSTREAM_UNAVAILABLE:'GitHub is temporarily unavailable. Try again.',RATE_LIMITED:'Too many GitHub requests. Try again in a minute.',VALIDATION_ERROR:'Choose up to 10 different repositories.',NOT_FOUND:'One or more repositories are no longer available. Sync and try again.'};
export function normalizeGithubStatus(value={}){return{configured:value.configured===true,connected:value.connected===true,status:value.status||null,account:value.account||null,flash:value.flash&&typeof value.flash==='object'?value.flash:null}}
export function normalizeGithubRepos(value={}){const items=Array.isArray(value.items)?value.items:[];return{items,selectedCount:Number.isInteger(value.selectedCount)?value.selectedCount:items.filter(item=>item.selected).length,maxSelected:Number.isInteger(value.maxSelected)?value.maxSelected:10}}
export function selectionBody(repoIds=[]){return{repoIds:[...repoIds]}}
export function isAllowedAuthorizeUrl(value,configuredBase='https://github.com'){if(typeof value!=='string')return false;try{const target=new URL(value),base=new URL(configuredBase.endsWith('/')?configuredBase:`${configuredBase}/`);return target.origin===base.origin&&target.pathname.startsWith(base.pathname)&&target.pathname.endsWith('/login/oauth/authorize')}catch{return false}}
export function flashText(flash){return flash?.type==='success'?FLASH_TEXT[flash.code]||'GitHub connection updated.':FLASH_TEXT[flash?.code]||''}
export function toggleRepositorySelection(selected,repoId,checked,max=10){const current=[...selected],has=current.includes(repoId);if(checked&&!has){if(current.length>=max)return null;return[...current,repoId]}if(!checked&&has)return current.filter(id=>id!==repoId);return current}
export function integrationErrorMessage(error){return ERROR_TEXT[error?.code]||((error?.statusCode===429)?ERROR_TEXT.RATE_LIMITED:'GitHub request failed. Please try again.')}
export function getGithubStatus(){return apiFetch('/integrations/github').then(normalizeGithubStatus)}
export function connectGithub(){return apiFetch('/integrations/github/connect',{method:'POST'})}
export function disconnectGithub(){return apiFetch('/integrations/github',{method:'DELETE'})}
export function syncGithubRepos(){return apiFetch('/integrations/github/repos/sync',{method:'POST'})}
export function getGithubRepos(){return apiFetch('/integrations/github/repos').then(normalizeGithubRepos)}
export function saveGithubSelection(repoIds){return apiFetch('/integrations/github/repos/selection',{method:'PUT',body:selectionBody(repoIds)}).then(normalizeGithubRepos)}
