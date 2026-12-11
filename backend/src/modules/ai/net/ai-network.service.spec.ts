import type { ProviderFetch } from './ai-network.service';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { loadConfig } from '../../../config/config.schema';
import { AppConfigService } from '../../../config/app-config.service';
import {
  AiNetworkService,
  createPinnedLookup,
  isBlockedAddress,
  lookupValidatedAddress,
  type HostResolver,
} from './ai-network.service';
import { AiProviderError } from '../provider-error';

const keyring = JSON.stringify({ test: Buffer.alloc(32, 7).toString('base64') });

function network(
  options: {
    allowPrivate?: boolean;
    resolver?: HostResolver;
    outboundFetch?: ProviderFetch;
  } = {},
) {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client',
    ENCRYPTION_KEYS: keyring,
    ENCRYPTION_KEY_ID: 'test',
    AI_ALLOW_PRIVATE_BASE_URLS: String(options.allowPrivate ?? false),
  });
  return new AiNetworkService(
    { config } as AppConfigService,
    options.resolver,
    options.outboundFetch,
  );
}

describe('AiNetworkService', () => {
  it('accepts a public HTTPS provider host and pins the validated address', async () => {
    let lookups = 0;
    const safe = network({
      resolver: () => {
        lookups += 1;
        return Promise.resolve([{ address: '8.8.8.8', family: 4 }]);
      },
    });
    const validated = await safe.validateBaseUrl('https://provider.example/v1');
    expect(validated.address).toBe('8.8.8.8');
    let pinned: { address: string; family: number } | undefined;
    lookupValidatedAddress(validated, {}, (_error, address, family) => {
      if (typeof address === 'string' && typeof family === 'number') {
        pinned = { address, family };
      }
    });
    expect(pinned).toEqual({ address: '8.8.8.8', family: 4 });
    expect(lookups).toBe(1);
  });

  it('uses the validated IP in the undici connection lookup callback', () => {
    const lookup = createPinnedLookup({
      baseUrl: new URL('https://provider.example'),
      hostname: 'provider.example',
      address: '8.8.8.8',
      family: 4,
    });
    let pinned: { address: string; family: number } | undefined;
    lookup('provider.example', {}, (error, address, family) => {
      expect(error).toBeNull();
      if (typeof address === 'string' && typeof family === 'number') {
        pinned = { address, family };
      }
    });
    expect(pinned).toEqual({ address: '8.8.8.8', family: 4 });
  });

  it('returns the address list and single address for the respective lookup callback styles', () => {
    const validated = {
      baseUrl: new URL('http://pinned.example.test'),
      hostname: 'pinned.example.test',
      address: '127.0.0.1',
      family: 4,
    };
    const lookup = createPinnedLookup(validated);
    let allAddresses: unknown;
    lookup('pinned.example.test', { all: true }, (error, address) => {
      expect(error).toBeNull();
      allAddresses = address;
    });
    expect(allAddresses).toEqual([{ address: '127.0.0.1', family: 4 }]);

    let singleAddress: unknown;
    let singleFamily: number | undefined;
    lookup('pinned.example.test', { all: false }, (error, address, family) => {
      expect(error).toBeNull();
      singleAddress = address;
      singleFamily = family;
    });
    expect(singleAddress).toBe('127.0.0.1');
    expect(singleFamily).toBe(4);
  });

  it('returns ENOTFOUND when the requested lookup family differs from the pinned address', () => {
    const lookup = createPinnedLookup({
      baseUrl: new URL('http://pinned.example.test'),
      hostname: 'pinned.example.test',
      address: '127.0.0.1',
      family: 4,
    });
    let errorCode: string | undefined;
    lookup('pinned.example.test', { family: 6 }, (error) => {
      errorCode = error?.code;
    });
    expect(errorCode).toBe('ENOTFOUND');
  });

  it('connects to a local server through an unresolved hostname using the pinned address', async () => {
    const server = createServer((_request, response) => response.end('pinned response'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const validated = {
      baseUrl: new URL(`http://pinned.example.test:${address.port}`),
      hostname: 'pinned.example.test',
      address: '127.0.0.1',
      family: 4,
    };
    const agent = new Agent({ connect: { lookup: createPinnedLookup(validated) } });
    try {
      const response = await undiciFetch(validated.baseUrl, { dispatcher: agent });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('pinned response');
    } finally {
      await agent.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it.each([
    'http://provider.example',
    'https://user:pass@provider.example',
    'https://provider.example:8443',
    'https://localhost',
    'https://service.localhost',
    'https://service.local',
    'https://service.internal',
    'https://127.0.0.1',
    'https://10.0.0.5',
    'https://172.16.0.1',
    'https://192.168.1.1',
    'https://169.254.169.254',
    'https://0.0.0.0',
    'https://[::1]',
    'https://[fc00::1]',
    'https://[fe80::1]',
    'https://[::ffff:127.0.0.1]',
    'https://100.64.0.1',
    'https://2130706433',
    'https://0177.0.0.1',
    'https://0x7f.1',
  ])('rejects unsafe provider URL %s', async (url) => {
    await expect(network().validateBaseUrl(url)).rejects.toBeInstanceOf(AiProviderError);
  });

  it('rejects a public-looking host that resolves to a private address', async () => {
    const safe = network({ resolver: () => Promise.resolve([{ address: '10.0.0.5', family: 4 }]) });
    await expect(safe.validateBaseUrl('https://provider.example')).rejects.toMatchObject({
      code: 'BLOCKED_URL',
    });
  });

  it('allows a private HTTP test endpoint only when explicitly enabled', async () => {
    const safe = network({
      allowPrivate: true,
      resolver: () => Promise.resolve([{ address: '127.0.0.1', family: 4 }]),
    });
    await expect(safe.validateBaseUrl('http://fake-provider.test:4321')).resolves.toMatchObject({
      address: '127.0.0.1',
    });
  });

  it('prefers IPv4 when IPv6 and IPv4 both resolve and private URLs are enabled', async () => {
    const safe = network({
      allowPrivate: true,
      resolver: () =>
        Promise.resolve([
          { address: '::1', family: 6 },
          { address: '127.0.0.1', family: 4 },
        ]),
    });
    await expect(safe.validateBaseUrl('http://localhost:20128/v1')).resolves.toMatchObject({
      address: '127.0.0.1',
      family: 4,
    });
  });

  it('uses IPv6 when DNS returns only IPv6', async () => {
    const safe = network({
      allowPrivate: true,
      resolver: () => Promise.resolve([{ address: '::1', family: 6 }]),
    });
    await expect(safe.validateBaseUrl('http://localhost:20128/v1')).resolves.toMatchObject({
      address: '::1',
      family: 6,
    });
  });

  it('rejects mixed public and private DNS answers while private URLs are disabled', async () => {
    const safe = network({
      resolver: () =>
        Promise.resolve([
          { address: '8.8.8.8', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ]),
    });
    await expect(safe.validateBaseUrl('https://provider.example')).rejects.toMatchObject({
      code: 'BLOCKED_URL',
    });
  });

  it('connects to the address resolved for that request and does not perform a second DNS lookup', async () => {
    let lookups = 0;
    let dispatcher: unknown;
    const outboundFetch = jest.fn((_url: string | URL, options?: { dispatcher?: unknown }) => {
      dispatcher = options?.dispatcher;
      return Promise.resolve(new Response('pinned'));
    }) as unknown as ProviderFetch;
    const safe = network({
      allowPrivate: true,
      resolver: () => {
        lookups += 1;
        return Promise.resolve([{ address: lookups === 1 ? '127.0.0.1' : '10.0.0.5', family: 4 }]);
      },
      outboundFetch,
    });
    const response = await safe.fetch('http://rebind-test.invalid/');
    expect(await response.text()).toBe('pinned');
    expect(lookups).toBe(1);
    expect(dispatcher).toBeDefined();
  });

  it('does not follow provider redirects', async () => {
    const safe = network({
      allowPrivate: true,
      resolver: () => Promise.resolve([{ address: '127.0.0.1', family: 4 }]),
      outboundFetch: jest.fn((_url: string | URL, options?: { redirect?: string }) => {
        expect(options?.redirect).toBe('manual');
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1/private' },
          }),
        );
      }) as unknown as ProviderFetch,
    });
    await expect(safe.fetch('http://redirect-test.invalid/')).rejects.toMatchObject({
      code: 'BLOCKED_URL',
    });
  });

  it('blocks all required special address ranges', () => {
    for (const address of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '224.0.0.1',
      '::',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '64:ff9b::7f00:1',
      '64:ff9b:1::a00:1',
      '2002:7f00:1::',
    ]) {
      expect(isBlockedAddress(address)).toBe(true);
    }
  });
});
