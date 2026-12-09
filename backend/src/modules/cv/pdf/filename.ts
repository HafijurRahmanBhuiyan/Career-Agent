export interface PdfFilename {
  filename: string;
  filenameStar: string;
}

// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f"'\\/<>:*?|]/g;

export function safePdfFilename(title: string): PdfFilename {
  const cleaned =
    title
      .replace(UNSAFE_CHARACTERS, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 100)
      .trim() || 'cv';
  const full = `${cleaned}.pdf`;
  const ascii = full
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/[^A-Za-z0-9._ -]/g, '_');
  return {
    filename: ascii.replace(/"/g, '_'),
    filenameStar: encodeURIComponent(full).replace(
      /['()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    ),
  };
}
