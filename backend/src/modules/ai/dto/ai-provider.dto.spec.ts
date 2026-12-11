import { plainToInstance } from 'class-transformer';
import { AiProviderKind } from '../../../generated/prisma/client';
import { CreateAiProviderDto, UpdateAiProviderDto } from './ai-provider.dto';

describe('AI provider model normalization', () => {
  it.each(['gemini-3.5-flash', 'models/gemini-3.5-flash', '  models/gemini-3.5-flash  '])(
    'normalizes create and update model value %s',
    (model) => {
      const create = plainToInstance(CreateAiProviderDto, {
        kind: AiProviderKind.GOOGLE_GEMINI,
        model,
      });
      const update = plainToInstance(UpdateAiProviderDto, {
        version: 1,
        displayName: 'Gemini',
        model,
        enabled: true,
      });

      expect(create.model).toBe('gemini-3.5-flash');
      expect(update.model).toBe('gemini-3.5-flash');
    },
  );
});
