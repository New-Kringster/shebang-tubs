// Which files a JavaScript source imports. Patterns over the text miss some ways of writing an import and follow
// commented ones, so this tells code apart from comments, strings, templates and regular expressions first.

// Space, comments, quoted strings, words, or any one other character.
const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|[\p{ID_Continue}$\u200c\u200d#]+|[\s\S]/uy;
// The rest of a template, up to its end or its next ${.
const TEMPLATE = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(`|\$\{)/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^\/\\\n[])+\/[a-z]*/y;
// After one of these a / starts a regular expression; after any other word it divides.
const BEFORE_REGEX = /^(return|typeof|instanceof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;

function tokens(code, file) {
  const found = [], braces = [], parens = [];
  const fail = () => { throw Error(`${file}: can't tell its code from its strings and comments`); };
  const word = (back) => found.at(-back)?.type === 'word' ? found.at(-back).value : '';
  let i = 0;
  const match = (pattern, at = i) => { pattern.lastIndex = at; return pattern.exec(code); };
  const regexNext = () => {
    const last = found.at(-1);
    if (!last) return true;
    if (last.type === 'word') return BEFORE_REGEX.test(last.value);
    // `if (a) /b/` is a regular expression, `(a) / b` divides.
    return last.type === 'punct' && (last.value === ')' ? last.head : last.value !== ']');
  };
  while (i < code.length) {
    const c = code[i];
    if (c === '`' || (c === '}' && braces.at(-1) === '${')) {
      if (c === '}') braces.pop();
      const m = match(TEMPLATE, i + 1) ?? fail();
      if (m[1] === '${') braces.push('${');
      // Only a template with nothing filled in says what it is.
      found.push(c === '`' && m[1] === '`' ? { type: 'string', value: m[0].slice(0, -1) } : { type: 'punct', value: m[1] === '`' ? '`' : '{' });
      i += 1 + m[0].length;
      continue;
    }
    const regex = c === '/' && code[i + 1] !== '/' && code[i + 1] !== '*' && regexNext() && match(REGEX);
    if (regex) {
      found.push({ type: 'regex' });
      i += regex[0].length;
      continue;
    }
    const [text] = match(TOKEN);
    i += text.length;
    if (/^(\s|\/\/|\/\*.)/.test(text)) continue;
    if (text === '/' && code[i] === '*') fail();
    if (c === '"' || c === "'") {
      if (text.length === 1) fail();
      found.push({ type: 'string', value: text.slice(1, -1) });
    } else if (/^[\p{ID_Continue}$#]/u.test(text)) found.push({ type: 'word', value: text });
    else {
      const token = { type: 'punct', value: text };
      if (text === '{') braces.push('{');
      else if (text === '}') braces.pop();
      else if (text === '(') parens.push(/^(if|while|for)$/.test(word(1)) || (word(1) === 'await' && word(2) === 'for'));
      else if (text === ')') token.head = parens.pop();
      found.push(token);
    }
  }
  if (braces.length) fail();
  return found;
}

/** The local files `code` (JavaScript, types already gone) imports, as written. Throws if one can't be known. */
export function localImports(code, file) {
  const found = [], all = tokens(code.replace(/^#!.*/, ''), file);
  const is = (at, value) => all[at]?.type === 'punct' && all[at].value === value;
  const add = ({ value }) => {
    if (/^(\/|#|file:)|\\/.test(value)) throw Error(`${file}: can't follow the import of ${value}`);
    if (value.startsWith('.')) found.push(value);
  };
  all.forEach(({ type, value }, k) => {
    // `a.from` and `a.import` are only names; `...import(x)` is not.
    if (type !== 'word' || (value !== 'from' && value !== 'import') || (is(k - 1, '.') && !is(k - 2, '.'))) return;
    if (all[k + 1]?.type === 'string') add(all[k + 1]);
    else if (value === 'import' && is(k + 1, '(')) {
      if (all[k + 2]?.type !== 'string' || !(is(k + 3, ')') || is(k + 3, ','))) {
        throw Error(`${file}: import() of something that isn't a literal, so nothing can tell what it loads`);
      }
      add(all[k + 2]);
    }
  });
  return found;
}
