const { randomBytes } = require('node:crypto');

const key = randomBytes(32).toString('base64');
process.stdout.write(
  `New 32-byte encryption key (store it only in backend/.env):\nENCRYPTION_KEYS={"local":"${key}"}\nSet ENCRYPTION_KEY_ID=local. Never commit the key.\n`,
);
