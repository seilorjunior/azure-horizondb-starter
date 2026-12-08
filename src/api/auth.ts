import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { webcrypto } from 'node:crypto';

export interface Caller {
  owner: string;
  displayName: string;
}

export function tokenVerifier(
  tenantId: string,
  clientId: string,
  key: JWTVerifyGetKey | webcrypto.CryptoKey | Uint8Array = createRemoteJWKSet(
    new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`),
  ),
) {
  return async (token: string): Promise<Caller> => {
    const options = {
      algorithms: ['RS256'],
      issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`,
      audience: clientId,
      requiredClaims: ['exp', 'iat', 'oid', 'tid', 'scp'],
    };
    const { payload } = typeof key === 'function'
      ? await jwtVerify(token, key, options)
      : await jwtVerify(token, key, options);
    if (payload.tid !== tenantId || typeof payload.oid !== 'string'
      || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payload.oid)
      || typeof payload.scp !== 'string' || !payload.scp.split(' ').includes('access_as_user')) {
      throw new Error('A delegated access_as_user token from the configured tenant is required.');
    }
    return {
      owner: `${tenantId}:${payload.oid}`,
      displayName: typeof payload.name === 'string' ? payload.name : 'Microsoft Entra user',
    };
  };
}
