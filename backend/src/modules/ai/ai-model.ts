export function normalizeAiModel(model: string): string {
  return model.trim().replace(/^(?:models\/)+/, '');
}
