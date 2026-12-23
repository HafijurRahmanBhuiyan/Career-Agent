import { Injectable } from '@nestjs/common';
import { readJsonLimited, safeFetch } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';

export class GmailApiError extends Error {
  constructor(
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(`GMAIL_${status}`);
  }
}

type GmailProfile = { emailAddress?: string; historyId?: string };
type GmailList = {
  messages?: Array<{ id: string; threadId: string }>;
  nextPageToken?: string;
  resultSizeEstimate?: number;
};
type GmailHistory = {
  history?: Array<{ messagesAdded?: Array<{ message?: { id?: string } }> }>;
  historyId?: string;
  nextPageToken?: string;
};

@Injectable()
export class GmailApiService {
  constructor(private readonly config: AppConfigService) {}
  private base() {
    return this.config.gmailApiBaseUrl.replace(/\/$/, '');
  }

  async getJson<T>(
    path: string,
    accessToken: string,
    params?: Record<string, string | string[] | undefined>,
  ): Promise<T> {
    const url = new URL(this.base() + path);
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
      else url.searchParams.set(k, v);
    }
    const res = await safeFetch(
      url,
      { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } },
      10000,
    );
    if (!res.ok) {
      let body: unknown = undefined;
      try {
        body = await readJsonLimited(res, 64 * 1024);
      } catch {
        body = undefined;
      }
      throw new GmailApiError(res.status, body);
    }
    return (await readJsonLimited(res, 2 * 1024 * 1024)) as T;
  }

  getProfile(accessToken: string) {
    return this.getJson<GmailProfile>(`/gmail/v1/users/me/profile`, accessToken);
  }

  async listMessages(
    accessToken: string,
    q: {
      q?: string;
      maxResults?: number;
      pageToken?: string;
      labelIds?: string[];
      includeSpamTrash?: boolean;
    },
  ) {
    const url = new URL(this.base() + '/gmail/v1/users/me/messages');
    if (q.q) url.searchParams.set('q', q.q);
    if (q.maxResults) url.searchParams.set('maxResults', String(q.maxResults));
    if (q.pageToken) url.searchParams.set('pageToken', q.pageToken);
    if (q.includeSpamTrash !== undefined)
      url.searchParams.set('includeSpamTrash', String(q.includeSpamTrash));
    for (const l of q.labelIds ?? []) url.searchParams.append('labelIds', l);
    const res = await safeFetch(
      url,
      { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } },
      10000,
    );
    if (!res.ok) {
      let body: unknown = undefined;
      try {
        body = await readJsonLimited(res, 64 * 1024);
      } catch {
        body = undefined;
      }
      throw new GmailApiError(res.status, body);
    }
    return (await readJsonLimited(res, 2 * 1024 * 1024)) as GmailList;
  }

  async getMessageMetadata(accessToken: string, id: string) {
    const url = new URL(this.base() + `/gmail/v1/users/me/messages/${encodeURIComponent(id)}`);
    url.searchParams.set('format', 'metadata');
    for (const h of ['From', 'Subject', 'Date', 'List-Id'])
      url.searchParams.append('metadataHeaders', h);
    const res = await safeFetch(
      url,
      { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } },
      10000,
    );
    if (!res.ok) {
      let body: unknown = undefined;
      try {
        body = await readJsonLimited(res, 64 * 1024);
      } catch {
        body = undefined;
      }
      throw new GmailApiError(res.status, body);
    }
    return await readJsonLimited(res, 1024 * 1024);
  }

  async getMessageFull(accessToken: string, id: string) {
    const url = new URL(this.base() + `/gmail/v1/users/me/messages/${encodeURIComponent(id)}`);
    url.searchParams.set('format', 'full');
    const res = await safeFetch(
      url,
      { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } },
      15000,
    );
    if (!res.ok) {
      let body: unknown = undefined;
      try {
        body = await readJsonLimited(res, 64 * 1024);
      } catch {
        body = undefined;
      }
      throw new GmailApiError(res.status, body);
    }
    return await readJsonLimited(res, 3 * 1024 * 1024);
  }

  async listHistory(accessToken: string, startHistoryId: string, pageToken?: string) {
    const url = new URL(this.base() + '/gmail/v1/users/me/history');
    url.searchParams.append('startHistoryId', startHistoryId);
    url.searchParams.append('historyTypes', 'messageAdded');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const res = await safeFetch(
      url,
      { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } },
      10000,
    );
    if (!res.ok) {
      let body: unknown = undefined;
      try {
        body = await readJsonLimited(res, 64 * 1024);
      } catch {
        body = undefined;
      }
      throw new GmailApiError(res.status, body);
    }
    return (await readJsonLimited(res, 2 * 1024 * 1024)) as GmailHistory;
  }
}
