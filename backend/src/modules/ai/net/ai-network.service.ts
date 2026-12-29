import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { AppConfigService } from '../../../config/app-config.service';
import { AiProviderError, mapProviderError } from '../provider-error';

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type HostResolver = (hostname: string) => Promise<ResolvedAddress[]>;
export type ProviderFetch = typeof undiciFetch;

export interface ValidatedBaseUrl {
  baseUrl: URL;
  hostname: string;
  address: string;
  family: number;
}

export interface PinnedLookupOptions {
  all?: boolean;
  family?: number;
}

export type PinnedLookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | ResolvedAddress[],
  family?: number,
) => void;

export function lookupValidatedAddress(
  validated: ValidatedBaseUrl,
  options: PinnedLookupOptions,
  callback: PinnedLookupCallback,
): void {
  if (
    typeof options.family === 'number' &&
    options.family !== 0 &&
    options.family !== validated.family
  ) {
    const error = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    callback(error, options.all ? [] : '', options.all ? undefined : 0);
    return;
  }
  if (options.all) {
    callback(null, [{ address: validated.address, family: validated.family }]);
    return;
  }
  callback(null, validated.address, validated.family);
}

export function createPinnedLookup(validated: ValidatedBaseUrl) {
  return (_hostname: string, options: unknown, callback: PinnedLookupCallback) => {
    const normalizedOptions =
      typeof options === 'number'
        ? { family: options }
        : typeof options === 'object' && options !== null
          ? (options as PinnedLookupOptions)
          : {};
    lookupValidatedAddress(validated, normalizedOptions, callback);
  };
}

const MAX_PROVIDER_RESPONSE_BYTES = 2 * 1024 * 1024;

function looksLikeObfuscatedIp(input: string, parsedHostname: string): boolean {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(input)?.[1] ?? '';
  if (authority.includes('@') || authority.startsWith('[')) return false;
  const rawHost = (authority.split(':')[0] ?? '').toLowerCase().replace(/\.$/, '');
  return isIP(rawHost) === 0 && rawHost !== parsedHostname.toLowerCase();
}

function ipv4IsBlocked(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a = 0, b = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && parts[2] === 0) ||
    (a === 192 && b === 0 && parts[2] === 2) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && parts[2] === 113) ||
    a >= 224
  );
}

function expandIpv6(address: string): number[] | undefined {
  const raw = address.toLowerCase().split('%')[0];
  if (raw === undefined) return undefined;
  let source = raw;
  const ipv4Tail = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(source)?.[1];
  if (ipv4Tail) {
    if (ipv4IsBlocked(ipv4Tail)) return undefined;
    const bytes = ipv4Tail.split('.').map(Number);
    source =
      source.slice(0, -ipv4Tail.length) +
      `${(((bytes[0] ?? 0) << 8) | (bytes[1] ?? 0)).toString(16)}:${(((bytes[2] ?? 0) << 8) | (bytes[3] ?? 0)).toString(16)}`;
  }
  const halves = source.split('::');
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1))
    return undefined;
  const zeroes: string[] = Array.from({ length: missing }, () => '0');
  const words = [...left, ...zeroes, ...right].map((word) => Number.parseInt(word, 16));
  if (
    words.length !== 8 ||
    words.some((word) => !Number.isInteger(word) || word < 0 || word > 65535)
  ) {
    return undefined;
  }
  return words;
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return ipv4IsBlocked(address);
  if (family !== 6) return true;
  const words = expandIpv6(address);
  if (words === undefined) return true;
  const allZero = words.every((word) => word === 0);
  const loopback = words.slice(0, 7).every((word) => word === 0) && words[7] === 1;
  const mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  if (mapped)
    return ipv4IsBlocked(
      `${(words[6] ?? 0) >> 8}.${(words[6] ?? 0) & 255}.${(words[7] ?? 0) >> 8}.${(words[7] ?? 0) & 255}`,
    );
  const first = words[0] ?? 0;
  const second = words[1] ?? 0;
  return (
    allZero ||
    loopback ||
    (first >= 0xfc00 && first <= 0xfdff) ||
    (first >= 0xfe80 && first <= 0xfebf) ||
    (first >= 0xff00 && first <= 0xffff) ||
    (first === 0x64 && second === 0xff9b && words.slice(2, 6).every((word) => word === 0)) ||
    (first === 0x64 && second === 0xff9b && (words[2] ?? 0) === 1) ||
    first === 0x2002
  );
}

function isPrivateAddress(address: string): boolean {
  return isBlockedAddress(address);
}

export class AiNetworkService {
  private readonly allowPrivate: boolean;
  private readonly resolver: HostResolver;

  constructor(
    config: AppConfigService,
    resolver?: HostResolver,
    private readonly outboundFetch: ProviderFetch = undiciFetch,
  ) {
    this.allowPrivate = config.config.aiAllowPrivateBaseUrls;
    this.resolver =
      resolver ??
      (async (hostname) => {
        const result = await dnsLookup(hostname, { all: true, verbatim: true });
        return result.map(({ address, family }) => ({ address, family }));
      });
  }

  async validateBaseUrl(input: string): Promise<ValidatedBaseUrl> {
    let baseUrl: URL;
    try {
      baseUrl = new URL(input);
    } catch {
      throw new AiProviderError('BLOCKED_URL');
    }
    const hostname = baseUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (
      baseUrl.username ||
      baseUrl.password ||
      looksLikeObfuscatedIp(input, hostname) ||
      (baseUrl.protocol !== 'https:' && baseUrl.protocol !== 'http:')
    ) {
      throw new AiProviderError('BLOCKED_URL');
    }
    const defaultPort = baseUrl.protocol === 'https:' ? '443' : '80';
    if (baseUrl.port && baseUrl.port !== defaultPort && !this.allowPrivate) {
      throw new AiProviderError('BLOCKED_URL');
    }
    if (
      !this.allowPrivate &&
      (hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal'))
    ) {
      throw new AiProviderError('BLOCKED_URL');
    }

    let addresses: ResolvedAddress[];
    try {
      addresses = isIP(hostname)
        ? [{ address: hostname, family: isIP(hostname) }]
        : await this.resolver(hostname);
    } catch {
      throw new AiProviderError('NETWORK');
    }
    if (addresses.length === 0) throw new AiProviderError('NETWORK');
    const blocked = addresses.some(({ address }) => isBlockedAddress(address));
    if (blocked && !this.allowPrivate) throw new AiProviderError('BLOCKED_URL');
    const selected = addresses.find(({ family }) => family === 4) ?? addresses[0];
    if (selected === undefined) throw new AiProviderError('NETWORK');
    if (
      baseUrl.protocol === 'http:' &&
      (!this.allowPrivate || !isPrivateAddress(selected.address))
    ) {
      throw new AiProviderError('BLOCKED_URL');
    }
    return { baseUrl, hostname, address: selected.address, family: selected.family };
  }

  async fetch(
    input: string | URL | Request,
    init: RequestInit = {},
    options: { streamResponse?: boolean } = {},
  ): Promise<Response> {
    const requestUrl = new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
    );
    const validated = await this.validateBaseUrl(requestUrl.origin);
    return this.fetchPinned(requestUrl, init, validated, options);
  }

  private async fetchPinned(
    url: URL,
    init: RequestInit,
    validated: ValidatedBaseUrl,
    options: { streamResponse?: boolean },
  ): Promise<Response> {
    if (
      url.protocol !== validated.baseUrl.protocol ||
      url.hostname.toLowerCase() !== validated.baseUrl.hostname.toLowerCase()
    ) {
      throw new AiProviderError('BLOCKED_URL');
    }
    const agent = new Agent({
      connect: {
        timeout: 10_000,
        lookup: createPinnedLookup(validated),
      },
    });
    try {
      const response = await this.outboundFetch(url, {
        ...init,
        redirect: 'manual',
        dispatcher: agent,
      } as unknown as Parameters<typeof undiciFetch>[1]);
      if (response.status >= 300 && response.status < 400) throw new AiProviderError('BLOCKED_URL');
      const declaredLength = Number(response.headers.get('content-length') ?? 0);
      if (declaredLength > MAX_PROVIDER_RESPONSE_BYTES) throw new AiProviderError('PROVIDER_ERROR');
      const headers = Object.fromEntries(response.headers.entries());
      if (options.streamResponse && response.body) {
        const upstreamReader = (response as unknown as Response).body?.getReader();
        if (upstreamReader) {
          let size = 0;
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { done, value } = await upstreamReader.read();
              if (done) {
                controller.close();
                return;
              }
              size += value.byteLength;
              if (size > MAX_PROVIDER_RESPONSE_BYTES) {
                await upstreamReader.cancel();
                controller.error(new AiProviderError('PROVIDER_ERROR'));
                return;
              }
              controller.enqueue(value);
            },
            async cancel(reason) {
              await upstreamReader.cancel(reason);
            },
          });
          return new Response(stream, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        }
      }
      const reader = (response as unknown as Response).body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (reader !== undefined) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_PROVIDER_RESPONSE_BYTES) {
            await reader.cancel();
            throw new AiProviderError('PROVIDER_ERROR');
          }
          chunks.push(value);
        }
      }
      const body = Buffer.concat(
        chunks.map((chunk) => Buffer.from(chunk)),
        size,
      );
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (error) {
      if (error instanceof AiProviderError) throw error;
      throw new AiProviderError(mapProviderError(error), error);
    } finally {
      await agent.close();
    }
  }
}
