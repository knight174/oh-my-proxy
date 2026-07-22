(function exposeCurlParser(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.proxyCurlParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  function tokenize(command) {
    const input = String(command || '').replace(/\\\r?\n/g, ' ');
    const tokens = [];
    let token = '';
    let quote = '';
    let escaping = false;

    for (const character of input) {
      if (escaping) {
        token += character;
        escaping = false;
        continue;
      }
      if (character === '\\' && quote !== "'") {
        escaping = true;
        continue;
      }
      if (quote) {
        if (character === quote) quote = '';
        else token += character;
        continue;
      }
      if (character === "'" || character === '"') {
        quote = character;
        continue;
      }
      if (/\s/.test(character)) {
        if (token) tokens.push(token);
        token = '';
        continue;
      }
      token += character;
    }
    if (escaping) token += '\\';
    if (quote) throw new Error('cURL 命令中存在未闭合的引号。');
    if (token) tokens.push(token);
    return tokens;
  }

  function parseHeader(rawHeader) {
    const separator = rawHeader.indexOf(':');
    if (separator <= 0) return null;
    const name = rawHeader.slice(0, separator).trim();
    const value = rawHeader.slice(separator + 1).trim();
    if (!name || /[\r\n]/.test(name) || /[\r\n]/.test(value)) return null;
    return { name, value };
  }

  function parseCurlHeaders(command) {
    const tokens = tokenize(command);
    if (!tokens.length || !/(^|[\\/])curl(?:\.exe)?$/i.test(tokens[0])) {
      throw new Error('请粘贴以 curl 开头的完整命令。');
    }

    const headers = new Map();
    const addHeader = (header) => {
      if (!header) return;
      headers.set(header.name.toLowerCase(), header);
    };

    for (let index = 1; index < tokens.length; index += 1) {
      const token = tokens[index];
      let rawHeader;
      let cookie;
      if (token === '-H' || token === '--header') rawHeader = tokens[++index];
      else if (token.startsWith('--header=')) rawHeader = token.slice('--header='.length);
      else if (token.startsWith('-H') && token.length > 2) rawHeader = token.slice(2);
      else if (token === '-b' || token === '--cookie') cookie = tokens[++index];
      else if (token.startsWith('--cookie=')) cookie = token.slice('--cookie='.length);
      else if (token.startsWith('-b') && token.length > 2) cookie = token.slice(2);

      if (rawHeader !== undefined) addHeader(parseHeader(rawHeader || ''));
      if (cookie !== undefined && cookie !== '') addHeader({ name: 'Cookie', value: cookie });
    }

    return [...headers.values()];
  }

  return { parseCurlHeaders, tokenize };
});
