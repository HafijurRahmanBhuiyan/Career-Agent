import { apiFetch } from './client.js';

export const JOB_SOURCES = ['ADZUNA', 'ARBEITNOW', 'REMOTEOK'];
export const ADZUNA_COUNTRIES = ['gb','us','at','au','be','br','ca','ch','de','es','fr','in','it','mx','nl','nz','pl','sg','za'];
export function buildSearchQuery({q='',location='',remoteOnly=false,sources=JOB_SOURCES,country='gb',sort='match'}={}){
  const params=new URLSearchParams();if(q.trim())params.set('q',q.trim());if(location.trim())params.set('location',location.trim());if(remoteOnly)params.set('remoteOnly','true');if(sources.length)params.set('sources',sources.join(','));if(sources.includes('ADZUNA'))params.set('country',country);if(sort!=='match')params.set('sort',sort);return params.toString();
}
export function searchJobs(options){const query=buildSearchQuery(options);return apiFetch(`/jobs/search${query?`?${query}`:''}`)}
export function listSaved(status){return apiFetch(`/jobs/saved${status?`?status=${encodeURIComponent(status)}`:''}`)}
export function saveJob(job){return apiFetch('/jobs/saved',{method:'POST',body:{source:job.source,externalId:job.externalId}})}
export function patchSaved(id,body){return apiFetch(`/jobs/saved/${encodeURIComponent(id)}`,{method:'PATCH',body})}
export function deleteSaved(id){return apiFetch(`/jobs/saved/${encodeURIComponent(id)}`,{method:'DELETE'})}
export function errorMessage(error){if(error?.statusCode===429||error?.code==='RATE_LIMITED')return 'Too many job searches. Try again in a minute.';if(error?.statusCode===503)return 'Job saving is temporarily unavailable. Try again.';if(error?.statusCode===409||error?.code==='CONFLICT')return 'That job is no longer available. Search again.';if(error?.statusCode===422||error?.code==='LIMIT_REACHED')return 'You have reached the saved jobs limit.';return 'Could not load jobs. Please try again.'}
export function groupSaved(items=[]){return{saved:items.filter(item=>item.status==='SAVED'),tracking:items.filter(item=>['APPLIED','INTERVIEW','OFFER','REJECTED'].includes(item.status))}}
export function normalizeSavedItem(row={}){return{id:row.id,status:row.status,notes:row.notes??'',createdAt:row.createdAt,updatedAt:row.updatedAt,snapshot:row.snapshot&&typeof row.snapshot==='object'?row.snapshot:{}}}
