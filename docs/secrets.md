# Secret storage

Provider API keys are encrypted in the backend using Node.js AES-256-GCM. The nonce is random for every encryption, and the user and record id are authenticated as additional data so ciphertext cannot be moved between provider rows or users. Ciphertext uses the versioned format `v1.<key-id>.<iv>.<tag>.<data>`.

OAuth access and refresh tokens use the same keyring and versioned ciphertext format. Their authenticated context is `oauth-token:<userId>:<connectionId>`, binding a token to its user and connection. Tokens are decrypted only inside server operations that call or revoke the provider. Rotating the master key follows the same process below; saving a connection encrypts its tokens with the current key id.

## Generate and configure a key

From `backend/`, run:

```bash
npm run secrets:generate-key
```

Copy the generated base64 value into `backend/.env` as a JSON keyring, then select its id:

```dotenv
ENCRYPTION_KEYS='{"primary":"<generated-base64-key>"}'
ENCRYPTION_KEY_ID=primary
```

`ENCRYPTION_KEYS` must map ids of 1–32 letters, digits, underscores or hyphens to base64 values that decode to exactly 32 bytes. Store the keyring only in the deployment secret store or a local untracked `backend/.env`. Never commit keys or paste them into logs, issue trackers or source code. Test configuration uses a fixed test-only key.

## Rotation

1. Back up the existing keyring securely.
2. Add a new id and a newly generated 32-byte key to `ENCRYPTION_KEYS`, retaining the old id.
3. Change `ENCRYPTION_KEY_ID` to the new id and deploy the keyring before new writes occur.
4. Records are re-encrypted with the current key whenever they are saved. Existing records can be migrated gradually this way; an operator may also run a separately reviewed batch re-encryption job.
5. Remove the old key only after every ciphertext using it has been re-encrypted and backups/rollback requirements have expired.

Losing a master key makes provider keys encrypted with it unreadable. Users will need to enter those provider keys again. Keep protected backups of all active and retiring keys.

## Outbound URL protections

Provider requests use the guarded `undici` fetch. It resolves and validates every address, pins the validated address to the connection, blocks private and special-use IP ranges and redirects, rejects credentials and unsafe ports, limits response size, and enforces connect/request timeouts. Custom URLs are checked at save time and again for each call. `AI_ALLOW_PRIVATE_BASE_URLS=true` is available only outside production for local test providers; production config rejects it.
